// iOS QA only. Ask the running host to manage grants so the test harness
// never opens a live database or reads a host's private settings.
const port = Number(process.env.TOT_PORT ?? 4317);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid TOT_PORT.');
const origin = `http://127.0.0.1:${port}`;

async function request(path, body) {
  const response = await fetch(`${origin}/api/machines${path}`, {
    method: body ? 'POST' : 'GET',
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
    headers: { Origin: origin, 'X-Tot-Request': '1', 'Content-Type': 'application/json' },
    body: body && JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`Host pairing request failed (${response.status}).`);
  return response.json();
}

export const readMachines = () => request('');
export const invite = (origin, label, access) => request('/invite', { origin, label, access });
export const revoke = deviceId => request('/revoke', { deviceId });
