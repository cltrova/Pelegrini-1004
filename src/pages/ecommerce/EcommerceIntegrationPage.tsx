import { EcommerceMasterOnly } from '@/components/ecommerce/EcommerceMasterOnly';
import { EcommerceSyncControl } from '@/components/ecommerce/EcommerceSyncControl';
import { AlertCircle, CheckCircle2, CircleOff, ExternalLink, RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { useFilialSelecionada } from '@/contexts/FilialSelecionadaContext';
import { useEcommerceData } from '@/hooks/useEcommerceData';
import { LoadingState } from '@/components/common/LoadingState';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import type { MercadoLivreConnectionStatus } from '@/modules/ecommerce/ecommerceTypes';

const unavailableActionsMessage = 'Cadastre as credenciais da aplicação Mercado Livre no servidor para habilitar a conexão.';

function formatDate(value: string | null | undefined) {
  if (!value) return 'Ainda não sincronizado';

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Data indisponível';

  return new Intl.DateTimeFormat('pt-BR', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(date);
}

function connectionLabel(status: MercadoLivreConnectionStatus | undefined) {
  switch (status) {
    case 'connected':
      return 'Conectado';
    case 'error':
      return 'Erro na conexão';
    case 'disconnected':
      return 'Desconectado';
    default:
      return 'Integração não configurada';
  }
}

function ConnectionIcon({ status }: { status: MercadoLivreConnectionStatus | undefined }) {
  if (status === 'connected') return <CheckCircle2 className="h-5 w-5 text-emerald-500" aria-hidden="true" />;
  if (status === 'error') return <AlertCircle className="h-5 w-5 text-destructive" aria-hidden="true" />;
  return <CircleOff className="h-5 w-5 text-muted-foreground" aria-hidden="true" />;
}

export function EcommerceIntegrationPage() { return <EcommerceMasterOnly><EcommerceIntegrationContent/></EcommerceMasterOnly>; }
function EcommerceIntegrationContent() {
  const { filialAtiva, codEmpresaContexto } = useFilialSelecionada();
  const branch = filialAtiva === 'chevrolet' ? 'chevrolet' : 'transmissao';
  const data = useEcommerceData({ branch, companyCode: codEmpresaContexto, resources: [] });
  const connectionQuery = data.connection;
  const connectionData = connectionQuery.data;
  const integration = connectionData?.integration;
  const connection = connectionData?.connection;
  const isInitialLoading = connectionQuery.isPending && !connectionData;
  const isSyncing = connectionQuery.isFetching && Boolean(connectionData);
  const hasError = connectionQuery.isError;
  const isConnected = connection?.status === 'connected';
  const actionLabel = isConnected ? 'Reconectar Mercado Livre' : 'Conectar Mercado Livre';
  const [isConnecting, setIsConnecting] = useState(false);
  const [connectError, setConnectError] = useState<string | null>(() =>
    new URLSearchParams(window.location.search).get('meli') === 'error'
      ? 'Não foi possível concluir a autorização no Mercado Livre. Tente conectar novamente.'
      : null);
  const errorMessage = connectionQuery.error instanceof Error
    ? connectionQuery.error.message
    : connection?.message ?? 'Tente novamente mais tarde.';

  async function handleConnect() {
    if (!integration?.canConnect || isConnecting) return;
    setIsConnecting(true);
    setConnectError(null);
    try {
      const { authorizationUrl } = await data.startOAuth();
      window.location.assign(authorizationUrl);
    } catch (error) {
      setConnectError(error instanceof Error ? error.message : 'Não foi possível iniciar a conexão.');
      setIsConnecting(false);
    }
  }

  if (isInitialLoading) {
    return <LoadingState message="Carregando integração do Mercado Livre" variant="content" />;
  }

  return (
    <main className="ec-page" aria-label="Configurações do Mercado Livre">

      <Tabs defaultValue="mercado-livre" className="w-full">
        <TabsList aria-label="Configurações do E-Commerce">
          <TabsTrigger value="mercado-livre">Mercado Livre</TabsTrigger>
        </TabsList>
        <TabsContent value="mercado-livre" className="mt-5 space-y-6">
      {hasError ? (
        <section className="rounded-lg border border-destructive/40 bg-destructive/5 p-5" role="alert">
          <div className="flex items-start gap-3">
            <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-destructive" aria-hidden="true" />
            <div>
              <h2 className="font-semibold">Não foi possível carregar a integração</h2>
              <p className="mt-1 text-sm text-muted-foreground">{errorMessage}</p>
            </div>
          </div>
        </section>
      ) : (
        <section className="ec-settings-grid">
          <div className="ec-settings-card">
            <div className="flex items-start justify-between gap-4">
              <div className="flex items-center gap-3">
                <ConnectionIcon status={connection?.status} />
                <div>
                  <h2 className="font-semibold">Status da conexão</h2>
                  <p className="text-sm text-muted-foreground">{connectionLabel(connection?.status)}</p>
                </div>
              </div>
              {isSyncing && (
                <span className="inline-flex items-center gap-2 text-sm text-primary" role="status">
                  <RefreshCw className="h-4 w-4 animate-spin" aria-hidden="true" />
                  Sincronizando informações
                </span>
              )}
            </div>

            {connection?.accountName && (
              <div className="mt-6 grid gap-4 sm:grid-cols-2">
                <div>
                  <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Conta conectada</p>
                  <p className="mt-1 font-medium">{connection.accountName}</p>
                </div>
                <div>
                  <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Última sincronização</p>
                  <p className="mt-1 font-medium">{formatDate(connection.lastSyncAt)}</p>
                </div>
              </div>
            )}

            <div className="mt-6 flex flex-wrap gap-3">
              <button
                type="button"
                disabled={!integration?.canConnect || isConnecting}
                onClick={handleConnect}
                aria-describedby="ecommerce-actions-note"
                className="ec-button ec-button-primary"
              >
                {isConnecting
                  ? <RefreshCw className="h-4 w-4 animate-spin" aria-hidden="true" />
                  : <ExternalLink className="h-4 w-4" aria-hidden="true" />}
                {isConnecting ? 'Conectando...' : actionLabel}
              </button>
              {isConnected && (
                <button
                  type="button"
                  disabled={!integration?.canDisconnect}
                  aria-describedby="ecommerce-actions-note"
                  className="inline-flex min-h-10 items-center gap-2 rounded-md border border-border px-4 py-2 text-sm font-medium opacity-60"
                >
                  Desconectar Mercado Livre
                </button>
              )}
            </div>
            <p id="ecommerce-actions-note" className="mt-3 text-sm text-muted-foreground">
              {integration?.message ?? (integration?.canConnect
                ? 'A autorização será feita com segurança no Mercado Livre.'
                : unavailableActionsMessage)}
            </p>
            {connectError && <p className="mt-2 text-sm text-destructive" role="alert">{connectError}</p>}
          </div>

          <div className="ec-settings-card">
            <h2 className="font-semibold">Configuração segura</h2><p className="ec-caption" style={{marginTop:8}}>A conexão já utiliza as credenciais protegidas no servidor.</p><details style={{marginTop:20}}><summary>Ver informações técnicas</summary>
            <dl className="mt-5 space-y-4 text-sm">
              <div className="flex items-center justify-between gap-4 border-b border-border pb-3">
                <dt className="text-muted-foreground">Client ID</dt>
                <dd className="font-medium">{integration?.clientIdConfigured ? 'Configurado' : 'Não configurado'}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">URI de redirecionamento</dt>
                <dd className="mt-2">
                  <input
                    aria-label="URI de redirecionamento"
                    value={integration?.redirectUri ?? 'Não configurada'}
                    readOnly
                    className="w-full rounded-md border border-border bg-muted/30 px-3 py-2 text-sm text-foreground outline-none"
                  />
                </dd>
              </div>
              <div className="flex items-center justify-between gap-4 border-t border-border pt-3">
                <dt className="text-muted-foreground">Escopos</dt>
                <dd className="text-right font-medium">{integration?.scopes.length ? integration.scopes.join(', ') : 'Definidos no backend'}</dd>
              </div>
            </dl></details>
          </div>
        </section>
      )}

      <EcommerceSyncControl connected={isConnected} sync={data.sync} onStart={data.startSync} pending={data.syncPending} />
      <section className="ec-settings-card">
        <h2 className="font-semibold">Integração protegida</h2>
        <p className="mt-2 max-w-3xl text-sm leading-6 text-muted-foreground">
          A autorização e os tokens ficam no servidor da Pelegrini. Esta tela não solicita nem armazena credenciais do Mercado Livre.
        </p>
      </section>
        </TabsContent>
      </Tabs>
    </main>
  );
}

export default EcommerceIntegrationPage;
