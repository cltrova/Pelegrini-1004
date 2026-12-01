import { BarChart3, FileText, MapPin, Truck, Wrench } from 'lucide-react';
import oficinaImagem from '@/assets/visitas/oficinas-ambiente.webp';
import relatoriosImagem from '@/assets/visitas/relatorios-ambiente.webp';
import './visitas-ambiente.css';

export function VisitasAmbiente({ aba, pausado }: { aba: string; pausado: boolean }) {
  return (
    <div className="visitas-ambiente" data-pausado={pausado || undefined} aria-hidden="true">
      <div className="visitas-ambiente__cena visitas-ambiente__oficinas" data-ativo={aba === 'oficinas'}>
        <div className="visitas-ambiente__imagem" style={{ backgroundImage: `url("${oficinaImagem}")` }} />
        <div className="visitas-ambiente__luz visitas-ambiente__luz--oficina" />
        <div className="visitas-ambiente__elevador visitas-ambiente__elevador--esquerda" />
        <div className="visitas-ambiente__elevador visitas-ambiente__elevador--direita" />
        <div className="visitas-ambiente__detalhe visitas-ambiente__detalhe--ferramenta"><Wrench /></div>
        <div className="visitas-ambiente__led" />
        <img className="visitas-ambiente__marca" src="/brand/casa-chevrolet-wordmark.png" alt="" />
      </div>
      <div className="visitas-ambiente__cena visitas-ambiente__relatorios" data-ativo={aba === 'historico'}>
        <div className="visitas-ambiente__imagem" style={{ backgroundImage: `url("${relatoriosImagem}")` }} />
        <div className="visitas-ambiente__luz visitas-ambiente__luz--dados" />
        <div className="visitas-ambiente__rota">
          <span className="visitas-ambiente__trajeto" />
          <span className="visitas-ambiente__ponto visitas-ambiente__ponto--inicio"><MapPin /></span>
          <span className="visitas-ambiente__ponto visitas-ambiente__ponto--fim"><MapPin /></span>
          <span className="visitas-ambiente__veiculo"><Truck /></span>
        </div>
        <div className="visitas-ambiente__detalhe visitas-ambiente__detalhe--grafico"><BarChart3 /></div>
        <div className="visitas-ambiente__detalhe visitas-ambiente__detalhe--documento"><FileText /></div>
        <img className="visitas-ambiente__marca" src="/brand/casa-chevrolet-wordmark.png" alt="" />
      </div>
    </div>
  );
}
