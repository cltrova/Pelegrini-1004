export const usageMonthPattern = /^\d{4}-(0[1-9]|1[0-2])$/;

export async function readVpsUsage(
  month: string | null,
  env: NodeJS.ProcessEnv,
  requestSignal: AbortSignal,
  fetchUsage = globalThis.fetch,
): Promise<{ percentage: number | null; partial: boolean }> {
  const url = env.VPS_USAGE_URL && URL.parse(env.VPS_USAGE_URL);
  const token = env.VPS_USAGE_READER_TOKEN?.trim();
  if (!url || url.protocol !== 'https:' || url.username || url.password || !token) {
    throw new Error('Coletor da VPS indisponível');
  }
  if (month) url.searchParams.set('month', month);
  const response = await fetchUsage(url, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
    signal: AbortSignal.any([requestSignal, AbortSignal.timeout(2_500)]),
    redirect: 'error',
    cache: 'no-store',
  });
  if (!response.ok) {
    void response.body?.cancel().catch(() => {});
    if (response.status === 404) return { percentage: null, partial: false };
    throw new Error('Coletor da VPS indisponível');
  }
  const report = await response.json();
  if ((month && report?.month !== month) || typeof report?.partial !== 'boolean' || !Array.isArray(report.companies)) {
    throw new Error('Resposta inválida do coletor da VPS');
  }
  const percentage = report.companies.find((row) => row?.id === 'pelegrini')?.percentage ?? null;
  if (percentage !== null && (!Number.isFinite(percentage) || percentage < 0 || percentage > 100)) {
    throw new Error('Percentual inválido do coletor da VPS');
  }
  return { percentage, partial: report.partial };
}
