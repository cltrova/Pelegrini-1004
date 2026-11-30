"""Regras da Inteligência geográfica sobre um dataset já autorizado pela fonte."""

from __future__ import annotations

import calendar
import json
from bisect import bisect_left, bisect_right
from collections import Counter, defaultdict
from dataclasses import dataclass, field
from datetime import date, timedelta
from decimal import Decimal
from functools import cached_property
from hashlib import sha256
from unicodedata import combining, normalize

__all__ = ["GeoAnalysis", "seller_geography"]

_REGIONS = {
    "Norte": "AC AM AP PA RO RR TO",
    "Nordeste": "AL BA CE MA PB PE PI RN SE",
    "Centro-Oeste": "DF GO MS MT",
    "Sudeste": "ES MG RJ SP",
    "Sul": "PR RS SC",
}
_REGION_BY_UF = {uf: region for region, states in _REGIONS.items() for uf in states.split()}
_LEVEL_DIMENSIONS = {"regiao": "regions", "uf": "states", "cidade": "cities", "pais": "countries"}
_GEO_DIMENSIONS = ("countries", "regions", "states", "cities")
_DIMENSIONS = (*_GEO_DIMENSIONS, "clients", "salespeople", "owners")
_PERSON_FILTERS = {"salespeople": ("sellerType", "sellerStatus"), "owners": ("ownerType", "ownerStatus")}
_METRICS = {"venda", "compradores", "carteira", "inativos"}
_OPPORTUNITIES = ("inativos180", "inativos90", "semCompra")
_ZERO = Decimal(0)


def _identity(value: str | None) -> str | None:
    return value if value and value.strip() else None


def _upper(value: str | None) -> str | None:
    return (value.strip().upper() or None) if value else None


def _text(value: str) -> str:
    decomposed = normalize("NFKD", value.casefold())
    return " ".join("".join(char for char in decomposed if not combining(char)).split())


def _date(value: str | None) -> date | None:
    return date.fromisoformat(value) if value is not None else None


def _number(value: Decimal | int) -> int | float:
    if isinstance(value, int) or value == value.to_integral_value():
        return int(value)
    return float(value)


def _percent(current: Decimal | int, previous: Decimal | int) -> int | float:
    return _number(Decimal(current - previous) * 100 / previous)


@dataclass(frozen=True, slots=True)
class _Place:
    country: str | None = None
    uf: str | None = None
    city: str | None = None
    ibge: str | None = None
    city_key: str | None = None

    @property
    def state(self) -> str | None:
        return self.uf if self.country == "BR" and self.uf in _REGION_BY_UF else None

    def key(self, dimension: str) -> str | None:
        if dimension == "countries":
            return self.country
        if dimension == "regions":
            return _REGION_BY_UF.get(self.state)
        if dimension == "states":
            return self.state
        return self.city_key

    def label(self, dimension: str) -> str | None:
        return (self.city or self.city_key) if dimension == "cities" else self.key(dimension)

    def location(self, dimension: str, value: Decimal | int) -> dict:
        row = {"key": self.key(dimension), "label": self.label(dimension), "value": _number(value)}
        if dimension == "cities":
            if self.uf:
                row["uf"] = self.uf
            if self.ibge:
                row["ibge"] = self.ibge
        return row


_UNLOCATED = _Place()


class _Municipalities:
    def __init__(self, rows):
        self.by_code = {}
        names = defaultdict(set)
        for row in rows:
            code, city, uf = row["ibge"], row["cidade"], _upper(row["uf"])
            self.by_code.setdefault(code, _Place("BR", uf, city, code, code))
            names[uf, _text(city)].add(code)
        self.by_name = {name: next(iter(codes)) for name, codes in names.items() if len(codes) == 1}

    def client_place(self, row) -> _Place:
        country, uf = _upper(row.get("pais")), _upper(row.get("uf"))
        city = (row.get("cidade") or "").strip() or None
        code = _identity(row.get("ibge"))
        if code in self.by_code and country in ("BR", None):
            return self.by_code[code]
        if country == "BR":
            if code:
                return _Place(country, uf, city, code, code)
            code = self.by_name.get((uf, _text(city))) if city else None
            if code:
                return self.by_code[code]
        if not city:
            return _Place(country, uf)
        identity = json.dumps([country, uf, _text(city)], ensure_ascii=False)
        key = "city:" + sha256(identity.encode("utf-8")).hexdigest()
        return _Place(country, uf, city, city_key=key)


@dataclass(frozen=True, slots=True)
class _Person:
    id: str
    name: str
    kind: str
    status: str


def _people(rows) -> tuple[_Person, ...]:
    return tuple(_Person(key, row.get("nome") or key, row["tipo"], row["situacao"])
                 for row in rows if (key := _identity(row.get("id"))))


@dataclass(frozen=True, slots=True)
class _Client:
    id: str
    name: str
    place: _Place = _UNLOCATED
    owners: tuple[_Person, ...] = ()
    metadata: dict = field(default_factory=dict)

    def record(self) -> dict:
        return {"id": self.id, "nome": self.name, "pais": self.place.country, "uf": self.place.uf,
                "cidade": self.place.city, **self.metadata}


def _clients(rows, municipalities: _Municipalities) -> dict[str, _Client]:
    # O cadastro pode repetir o mesmo ID por vínculo de responsabilidade.
    first_rows = {}
    owners = defaultdict(dict)
    metadata = defaultdict(dict)
    for row in rows:
        key = _identity(row.get("id"))
        if key:
            first_rows.setdefault(key, row)
            owners[key].update(dict.fromkeys(_people(row.get("responsaveis", ()))))
            for name in ("clienteRef", "atualizadoEm"):
                if name in row and metadata[key].get(name) is None:
                    metadata[key][name] = row[name]
    return {
        key: _Client(key, row.get("nome") or key, municipalities.client_place(row),
                     tuple(owners[key]), metadata[key])
        for key, row in first_rows.items()
    }


@dataclass(frozen=True, slots=True)
class _Movement:
    key: tuple[str, str, str]
    day: date
    client: _Client | None
    amount: Decimal
    unknown_return: bool
    sellers: tuple[_Person, ...]

    @property
    def place(self) -> _Place:
        return self.client.place if self.client else _UNLOCATED


def _read_movements(rows, clients, end=None):
    for row in rows:
        day = date.fromisoformat(row["data"])
        channel = row.get("canal")
        if (end is not None and day > end) or channel == "mercado_livre":
            continue
        kind = row["tipo"]
        customer_id = _identity(row.get("cliente_id"))
        customer = clients.get(customer_id)
        if customer_id and customer is None:
            customer = clients[customer_id] = _Client(customer_id, customer_id)
        amount = Decimal(str(row["valor"]))
        if not amount.is_finite():
            raise ValueError("valor fiscal deve ser finito")
        key = row["empresa"], kind, row["documento"]
        yield _Movement(key, day, customer, amount, kind == "devolucao" and channel != "regular",
                        _people(row.get("vendedores", ())))


@dataclass(frozen=True)
class _Document:
    key: tuple[str, str, str]
    rows: list[_Movement]

    @cached_property
    def amount(self) -> Decimal:
        return sum((row.amount for row in self.rows), _ZERO)

    @property
    def positive_sale(self) -> bool:
        return self.key[1] == "venda" and self.amount > 0

    def purchase_dates(self) -> dict[str, date]:
        if not self.positive_sale:
            return {}
        amounts = defaultdict(Decimal)
        dates = {}
        for row in self.rows:
            if row.client:
                key = row.client.id
                amounts[key] += row.amount
                dates[key] = max(row.day, dates.get(key, row.day))
        return {key: day for key, day in dates.items() if amounts[key] > 0}

    def record(self) -> dict:
        clients = {row.client.id if row.client else None: row.client for row in self.rows}
        client = next(iter(clients.values())) if len(clients) == 1 else None
        fields = client.record() if client else dict.fromkeys(("nome", "pais", "uf", "cidade"))
        _, kind, document = self.key
        return {**fields, "id": json.dumps(self.key, ensure_ascii=False, separators=(",", ":")),
                "venda": _number(self.amount), "data": max(row.day for row in self.rows).isoformat(),
                "documento": document, "tipo": kind}


def _documents(movements) -> list[_Document]:
    grouped = defaultdict(list)
    for row in movements:
        grouped[row.key].append(row)
    return [_Document(key, rows) for key, rows in grouped.items()]


def _purchase_dates(documents):
    for document in documents:
        yield from document.purchase_dates().items()


def _amounts(movements, key_of) -> dict:
    totals = defaultdict(Decimal)
    for row in movements:
        key = key_of(row)
        if key is not None:
            totals[key] += row.amount
    return dict(totals)


@dataclass(frozen=True)
class _Period:
    start: date
    end: date

    def intersect(self, other: _Period) -> _Period | None:
        start, end = max(self.start, other.start), min(self.end, other.end)
        return _Period(start, end) if start <= end else None

    def prior_year(self) -> _Period | None:
        if self.start.year == 1:
            return None

        def shift(day):
            year = day.year - 1
            return day.replace(year=year, day=min(day.day, calendar.monthrange(year, day.month)[1]))

        return _Period(shift(self.start), shift(self.end))


def _month(day: date) -> _Period:
    last = calendar.monthrange(day.year, day.month)[1]
    return _Period(day.replace(day=1), day.replace(day=last))


def _series_buckets(period: _Period, daily: bool):
    day = period.start
    while day <= period.end:
        bucket = _Period(day, day) if daily else _month(day)
        yield bucket
        if bucket.end >= period.end:
            break
        day = bucket.end + timedelta(days=1)


@dataclass(frozen=True)
class _Coverage:
    start: date | None
    end: date | None
    complete: bool
    roster: bool
    history: bool
    cities: frozenset[str] | None

    @classmethod
    def read(cls, row) -> _Coverage:
        cities = row.get("cidades")
        return cls(_date(row.get("inicio")), _date(row.get("fim")), bool(row.get("completa")),
                   bool(row.get("cadastro_completo")), bool(row.get("historico_completo")),
                   None if cities is None else frozenset(cities))

    def includes_day(self, day: date) -> bool:
        return self.start is not None and self.end is not None and self.start <= day <= self.end

    def covers(self, period: _Period | None) -> bool:
        return (period is not None and self.complete and self.includes_day(period.start)
                and self.includes_day(period.end))

    def covers_place(self, place: _Place) -> bool:
        return self.cities is None or place.ibge in self.cities

    def status(self, period: _Period | None, observed: bool, covered_scope: bool) -> str:
        if covered_scope and self.covers(period):
            return "complete"
        if observed or (period and (self.start or self.end)
                        and (self.start is None or period.end >= self.start)
                        and (self.end is None or period.start <= self.end)):
            return "partial"
        return "unavailable"


def _ranked(rows) -> list[dict]:
    return sorted(rows, key=lambda row: (-row["value"], _text(row["label"]), row["key"]))


def _page(rows: list[dict], page: int, size: int) -> list[dict]:
    size = max(1, size)
    offset = (max(1, page) - 1) * size
    return rows[offset:offset + size]


class GeoAnalysis:
    """Consulta de leitura. Datas de início e fim são inclusivas."""

    def __init__(self, dataset: dict, filters: dict, locality: str | None = None):
        self._start = _date(filters.get("start"))
        self._end = date.fromisoformat(filters["end"])
        if self._start and self._start > self._end:
            raise ValueError("start deve ser anterior ou igual a end")
        self._dimension = _LEVEL_DIMENSIONS[filters.get("level", "cidade")]
        self._locality = locality
        self._metric = filters.get("metric", "venda")
        if self._metric not in _METRICS:
            raise ValueError("Métrica geográfica inválida")
        self._filters = {
            name: frozenset(_upper(key) if name in {"countries", "states"} else key
                            for key in (filters.get(name) or ()))
            for name in _DIMENSIONS
        }
        self._person_filters = {name: tuple(filters.get(attr, "all") for attr in attrs)
                                for name, attrs in _PERSON_FILTERS.items()}
        self._municipalities = _Municipalities(dataset.get("municipios", ()))
        self._registry = _clients(dataset.get("clientes", ()), self._municipalities)
        self._clients = dict(self._registry)
        self._coverage = _Coverage.read(dataset.get("cobertura", {}))
        rows = _read_movements(dataset.get("movimentos", ()), self._clients, self._end)
        self._movements = tuple(sorted(rows, key=lambda row: row.day))
        anchors = [self._coverage.start, self._movements[0].day if self._movements else None]
        start = self._start or min((day for day in anchors if day), default=None)
        self._period = _Period(start, self._end) if start and start <= self._end else None
        self._prior_period = self._period.prior_year() if self._period else None

    def _selection(self, dimension, omit):
        return () if dimension == omit else self._filters[dimension]

    def _person_selected(self, dimension, omit=None):
        return bool(self._selection(dimension, omit) or self._person_filters[dimension] != ("all", "all"))

    def _person_matches(self, person, dimension, omit=None):
        keys = self._selection(dimension, omit)
        kind, status = self._person_filters[dimension]
        return ((not keys or person.id in keys) and (kind == "all" or person.kind == kind)
                and (status == "all" or person.status == status))

    def _people_match(self, people, dimension, omit=None):
        return (not self._person_selected(dimension, omit)
                or any(self._person_matches(person, dimension, omit) for person in people))

    def _place_matches(self, place, omit=None):
        if self._locality and place.key(self._dimension) != self._locality:
            return False
        for dimension in _GEO_DIMENSIONS:
            keys = self._selection(dimension, omit)
            if keys and place.key(dimension) not in keys:
                return False
        return True

    def _client_matches(self, client, omit=None):
        keys = self._selection("clients", omit)
        return ((not keys or (client and client.id in keys))
                and self._place_matches(client.place if client else _UNLOCATED, omit)
                and self._people_match(client.owners if client else (), "owners", omit))

    def _has_entity_filter(self):
        return self._filters["clients"] or any(self._person_selected(name) for name in _PERSON_FILTERS)

    @cached_property
    def _scoped_movements(self):
        return tuple(row for row in self._movements
                     if self._client_matches(row.client) and self._people_match(row.sellers, "salespeople"))

    @cached_property
    def _scoped_dates(self):
        return tuple(row.day for row in self._scoped_movements)

    def _during(self, period: _Period | None):
        if period is None:
            return ()
        left = bisect_left(self._scoped_dates, period.start)
        right = bisect_right(self._scoped_dates, period.end)
        return self._scoped_movements[left:right]

    @cached_property
    def _current(self):
        return self._during(self._period)

    @cached_property
    def _prior(self):
        return self._during(self._prior_period)

    @cached_property
    def _current_documents(self):
        return _documents(self._current)

    @cached_property
    def _buyers(self):
        return {key for key, _ in _purchase_dates(self._current_documents)}

    @cached_property
    def _last_purchases(self):
        latest = {}
        for key, day in _purchase_dates(_documents(self._scoped_movements)):
            latest[key] = max(day, latest.get(key, day))
        return latest

    @cached_property
    def _roster(self):
        by_seller = self._person_selected("salespeople")
        return {key: client for key, client in self._registry.items()
                if self._client_matches(client) and (not by_seller or key in self._last_purchases)}

    @cached_property
    def _portfolio(self):
        return {key: client for key, client in self._roster.items() if key in self._last_purchases}

    @cached_property
    def _coverage_places(self):
        places = {client.place for client in self._roster.values()}
        places.update(row.place for row in self._scoped_movements)
        if not self._has_entity_filter():
            places.update(place for place in self._municipalities.by_code.values() if self._place_matches(place))
        return places

    @cached_property
    def _coverage_by_location(self):
        grouped = defaultdict(set)
        for place in self._coverage_places:
            grouped[place.key(self._dimension)].add(place)
        return grouped

    def _scope_covered(self, locality=None):
        if self._coverage.cities is None:
            return True
        locality = locality or self._locality
        if locality is not None and self._dimension == "cities":
            return locality in self._coverage.cities
        if locality is None and self._filters["cities"]:
            return self._filters["cities"] <= self._coverage.cities
        places = self._coverage_places if locality is None else self._coverage_by_location.get(locality)
        return bool(places) and all(self._coverage.covers_place(place) for place in places)

    def _history_available(self, end):
        return self._coverage.complete and self._coverage.history and self._coverage.includes_day(end)

    @cached_property
    def _inactive_now(self):
        if not self._history_available(self._end):
            return {}
        result = {}
        for key, client in self._portfolio.items():
            days = (self._end - self._last_purchases[key]).days
            if days > 90 and self._coverage.covers_place(client.place):
                result[key] = days
        return result

    @cached_property
    def _locations_from_sales(self):
        return {row.place.key(self._dimension): row.place for row in (*self._prior, *self._current)
                if row.place.key(self._dimension) is not None}

    def _locations(self):
        if self._metric == "venda":
            places = (row.place for row in self._current)
            values = _amounts(self._current, lambda row: row.place.key(self._dimension))
        else:
            ids = {"compradores": lambda: self._buyers, "carteira": lambda: self._portfolio,
                   "inativos": lambda: self._inactive_now}[self._metric]()
            places = [self._clients[key].place for key in sorted(ids)]
            values = Counter(place.key(self._dimension) for place in places)
        representatives = {}
        for place in places:
            representatives.setdefault(place.key(self._dimension), place)
        locations = [place.location(self._dimension, values[key])
                     for key, place in representatives.items() if key is not None]
        return _ranked(locations)

    def _map_coverage(self):
        if self._metric in {"carteira", "inativos"}:
            available = self._coverage.roster and self._history_available(self._end)
        else:
            available = self._coverage.covers(self._period)
        if not available:
            return {"all": False, "keys": []}

        if self._coverage.cities is None and not self._locality and not any(self._filters[key] for key in _GEO_DIMENSIONS):
            return {"all": True, "keys": []}

        places = set(self._municipalities.by_code.values())
        places.update(client.place for client in self._clients.values())
        locations = {key for place in places if self._place_matches(place)
                     and (key := place.key(self._dimension))}
        return {"all": False, "keys": sorted(key for key in locations if self._scope_covered(key))}

    @cached_property
    def _municipalities_with_proof(self):
        if self._dimension != "cities" or not self._coverage.covers(self._period):
            return ()
        if (self._start is None or self._person_selected("salespeople")) and not self._history_available(self._end):
            return ()
        narrowed = self._has_entity_filter()
        if narrowed and not self._coverage.roster:
            return ()
        selected = {client.place.ibge for client in self._roster.values()} if narrowed else set()
        return tuple(place for code, place in self._municipalities.by_code.items()
                     if (not narrowed or code in selected) and self._place_matches(place)
                     and self._coverage.covers_place(place))

    def _never_billed(self):
        if not self._municipalities_with_proof:
            return []
        billed = {self._clients[key].place.ibge for key in self._buyers}
        return _ranked(place.location("cities", 0) for place in self._municipalities_with_proof
                       if place.ibge not in billed)

    @cached_property
    def _declines(self):
        if not self._coverage.covers(self._period) or not self._coverage.covers(self._prior_period):
            return []
        by_location = lambda row: row.place.key(self._dimension)
        before = _amounts(self._prior, by_location)
        now = _amounts(self._current, by_location)
        falls = []
        for key, previous in before.items():
            current = now.get(key, _ZERO)
            if previous > 0 and current < previous and self._scope_covered(key):
                place = self._locations_from_sales[key]
                falls.append({"key": key, "label": place.label(self._dimension), "value": _number(current),
                              "delta": _number(current - previous), "percent": _percent(current, previous)})
        return sorted(falls, key=lambda row: (row["delta"], row["key"]))

    @cached_property
    def _client_sales(self):
        return _amounts(self._current, lambda row: row.client.id if row.client else None)

    @cached_property
    def _opportunities(self):
        sem_compra = set()
        if self._coverage.covers(self._period):
            sem_compra = {key for key, client in self._roster.items()
                          if key not in self._buyers and self._coverage.covers_place(client.place)}
        return {"semCompra": sem_compra, "inativos90": set(self._inactive_now),
                "inativos180": {key for key, days in self._inactive_now.items() if days > 180}}

    def _portfolio_complete(self):
        return self._coverage.roster and self._history_available(self._end) and self._scope_covered()

    def summary(self) -> dict:
        """Agrega o líquido fiscal e as contagens distintas do recorte."""
        scope_covered = self._scope_covered()
        fiscal_status = self._coverage.status(self._period, bool(self._current), scope_covered)
        portfolio_complete = self._portfolio_complete()
        coverage = fiscal_status
        if coverage == "complete" and self._metric in {"carteira", "inativos"} and not portfolio_complete:
            coverage = "partial"
        fiscal_available = bool(self._current) or fiscal_status == "complete"
        buyer_places = [self._clients[key].place for key in self._buyers]
        cities = len({place.city_key for place in buyer_places if place.city_key})
        if self._dimension == "countries":
            countries = {client.place.country for client in self._portfolio.values() if client.place.country}
            localities = len(countries) if portfolio_complete else None
        else:
            localities = len({place.state for place in buyer_places if place.state}) if fiscal_available else None
        total = sum((doc.amount for doc in self._current_documents), _ZERO)
        positive_docs = sum(doc.positive_sale for doc in self._current_documents)
        sem_compra_complete = self._coverage.roster and fiscal_status == "complete"
        return {
            "kpis": {"venda": _number(total) if fiscal_available else None,
                     "compradores": len(self._buyers) if fiscal_available else None,
                     "ticket": _number(total / positive_docs) if positive_docs else None,
                     "cidades": cities if fiscal_available else None, "localidades": localities,
                     "carteira": len(self._portfolio) if portfolio_complete else None},
            "coverage": coverage,
            "locations": self._locations(),
            "mapCoverage": self._map_coverage(),
            "neverBilled": self._never_billed(),
            "neverBilledVerified": bool(self._municipalities_with_proof),
            "opportunities": {"semCompra": len(self._opportunities["semCompra"]) if sem_compra_complete else None,
                              "inativos90": len(self._opportunities["inativos90"]) if portfolio_complete else None,
                              "inativos180": len(self._opportunities["inativos180"]) if portfolio_complete else None,
                              "declines": [dict(row) for row in self._declines]},
            "unknownReturns": len({row.key for row in self._current if row.unknown_return}),
        }

    def _option_pairs(self, dimension):
        # Mantém as demais seleções ao oferecer alternativas para a própria faceta.
        historical = self._metric in {"carteira", "inativos"}
        rows = [row for row in self._movements
                if (historical or self._start is None or row.day >= self._start)
                and self._client_matches(row.client, dimension)
                and self._people_match(row.sellers, "salespeople", dimension)]
        if dimension == "salespeople":
            return ((person.id, person.name) for row in rows for person in row.sellers
                    if self._person_matches(person, dimension, dimension))
        clients = {row.client.id: row.client for row in rows if row.client}
        if not self._person_selected("salespeople", dimension):
            clients.update((key, client) for key, client in self._registry.items()
                           if self._client_matches(client, dimension))
        if dimension == "clients":
            return ((client.id, client.name) for client in clients.values())
        if dimension == "owners":
            return ((person.id, person.name) for client in clients.values() for person in client.owners
                    if self._person_matches(person, dimension, dimension))
        places = [client.place for client in clients.values()]
        if not self._has_entity_filter():
            places.extend(place for place in self._municipalities.by_code.values()
                          if self._place_matches(place, dimension))
        return ((place.key(dimension), place.label(dimension)) for place in places)

    def options(self) -> dict:
        """Retorna opções para multisseleção, com as outras dimensões aplicadas."""
        result = {}
        for dimension in _DIMENSIONS:
            labels = {}
            for key, label in self._option_pairs(dimension):
                if key is not None and (key not in labels or label < labels[key]):
                    labels[key] = label
            result[dimension] = [{"key": key, "label": label} for key, label in
                                 sorted(labels.items(), key=lambda item: (_text(item[1]), item[0]))]
        return result

    def _period_sales(self, period, scope_covered):
        rows = self._during(period)
        complete = scope_covered and self._coverage.covers(period)
        value = sum((row.amount for row in rows), _ZERO) if rows or complete else None
        return value, complete

    def series(self) -> dict:
        """Evolução da venda líquida por dia em um mês, ou por mês em recortes maiores."""
        period = self._period
        if period is None:
            return {"kind": "line", "points": [], "change": None}
        daily = _month(period.start) == _month(period.end)
        scope_covered = self._scope_covered()
        points = []
        used_prior = None
        for bucket in _series_buckets(period, daily):
            within = period.intersect(bucket)
            past_bucket = bucket.prior_year()
            if past_bucket and not daily:
                past_bucket = _month(past_bucket.start)
            prior = self._prior_period.intersect(past_bucket) if self._prior_period and past_bucket else None
            # Dois dias de fevereiro podem cair na mesma data do ano anterior.
            if daily and prior == used_prior:
                prior = None
            if prior is not None:
                used_prior = prior
            current, now_complete = self._period_sales(within, scope_covered)
            previous, past_complete = self._period_sales(prior, scope_covered)
            day = bucket.start
            key = day.isoformat() if daily else day.isoformat()[:7]
            label = f"{day.day:02d}/{day.month:02d}" if daily else f"{day.month:02d}/{day.year:04d}"
            points.append({"key": key, "label": label, "current": None if current is None else _number(current),
                           "previous": None if previous is None else _number(previous),
                           "partial": within != bucket or not now_complete or not past_complete})
        change = None
        if scope_covered and self._coverage.covers(period) and self._coverage.covers(self._prior_period):
            current, _ = self._period_sales(period, scope_covered)
            previous, _ = self._period_sales(self._prior_period, scope_covered)
            if previous > 0:
                change = _percent(current, previous)
        return {"kind": "bar" if daily else "line", "points": points, "change": change}

    def _record_clients(self, kind, opportunity):
        if opportunity is not None:
            return self._opportunities.get(opportunity, ())
        if kind == "oportunidades":
            return set().union(*self._opportunities.values())
        if self._metric == "carteira":
            return self._portfolio
        if self._metric == "inativos":
            return self._inactive_now
        if self._metric == "compradores":
            return self._buyers
        return set(self._roster) | {row.client.id for row in self._scoped_movements if row.client}

    def _client_record(self, client, opportunity):
        key = client.id
        last = self._last_purchases.get(key)
        status = opportunity or next((name for name in _OPPORTUNITIES if key in self._opportunities[name]), None)
        return {**client.record(), "venda": _number(self._client_sales.get(key, _ZERO)),
                "ultimaCompra": last.isoformat() if last else None,
                "diasSemCompra": (self._end - last).days if last else None, "situacao": status}

    def records(self, kind, search="", sort="", descending=False, page=1, page_size=50,
                locality=None, opportunity=None) -> dict:
        """Consulta registros gerenciais. locality é uma chave do nível geográfico atual."""
        if kind == "vendas":
            documents = self._current_documents
            if locality is not None or opportunity is not None:
                wanted = self._opportunities.get(opportunity, ()) if opportunity is not None else None
                documents = _documents(row for row in self._current
                                       if (locality is None or row.place.key(self._dimension) == locality)
                                       and (wanted is None or (row.client and row.client.id in wanted)))
            rows = [document.record() for document in documents]
            default_sort = "data"
        elif kind in {"clientes", "oportunidades"}:
            rows = [self._client_record(self._clients[key], opportunity)
                    for key in self._record_clients(kind, opportunity)
                    if locality is None or self._clients[key].place.key(self._dimension) == locality]
            default_sort = "nome"
        else:
            raise ValueError("Tipo de registro geográfico inválido")
        query = _text(search)
        if query:
            searchable = ("id", "nome", "pais", "uf", "cidade", "documento", "tipo", "clienteRef")
            rows = [row for row in rows if any(query in _text(str(row[name])) for name in searchable
                                               if row.get(name) is not None)]
        sort = sort if any(sort in row for row in rows) else default_sort
        rows.sort(key=lambda row: row["id"])
        valid = [row for row in rows if row.get(sort) is not None]
        valid.sort(key=lambda row: _text(str(row[sort])) if not isinstance(row[sort], (int, float)) else row[sort],
                   reverse=descending)
        ordered = valid + [row for row in rows if row.get(sort) is None]
        return {"items": ordered if page_size is None else _page(ordered, page, page_size), "total": len(ordered)}

    def export(self, kind, search="", sort="", descending=False, locality=None, opportunity=None) -> dict:
        """Mesma consulta de records, com todos os registros da seleção."""
        return self.records(kind, search=search, sort=sort, descending=descending,
                            page_size=None, locality=locality, opportunity=opportunity)


def seller_geography(dataset: dict, uf=None, cidade=None, page=1, search="") -> dict:
    """Resume os clientes atendidos. A busca filtra cidades ou os nomes da cidade selecionada."""
    municipalities = _Municipalities(dataset.get("municipios", ()))
    registry = _clients(dataset.get("clientes", ()), municipalities)
    movements = _read_movements(dataset.get("movimentos", ()), dict(registry), date.today())
    served = {key for key, _ in _purchase_dates(_documents(movements))}
    clients = [client for key, client in registry.items() if key in served]
    state = _upper(uf)
    states = Counter(client.place.state for client in clients if client.place.state)
    within = [client for client in clients if state is None or client.place.state == state]
    city_places = [client.place for client in within if client.place.city_key
                   and (state is not None or (client.place.state and client.place.ibge))]
    city_counts = Counter(place.city_key for place in city_places)
    places = {place.city_key: place for place in city_places}

    def city_rows(keys):
        return _ranked({"key": key, "label": places[key].label("cities"), "value": city_counts[key]} for key in keys)

    query = _text(search)
    cities = city_rows(city_counts) if cidade is None else []
    if query:
        cities = [row for row in cities if query in _text(row["label"]) or query in row["key"]]
    city_map = []
    if state is not None:
        official = {code: place for code, place in municipalities.by_code.items() if place.state == state}
        places.update(official)
        city_map = city_rows(key for key, place in places.items() if place.ibge)
    matching = []
    if state is not None and cidade is not None:
        matching = [client for client in within if cidade == client.place.city_key
                    and (not query or query in _text(client.name))]
    matching.sort(key=lambda client: (_text(client.name), client.id))
    names = [{"id": client.id, "nome": client.name} for client in matching]
    return {"total": len(within), "states": _ranked({"key": key, "label": key, "value": value}
                                                   for key, value in states.items()),
            "cities": _page(cities, page, 20), "cityMap": city_map,
            "cityTotal": len(names) if cidade is not None else len(cities),
            "items": _page(names, page, 20)}
