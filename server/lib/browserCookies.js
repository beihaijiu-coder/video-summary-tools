import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export async function getBrowserCookieHeader({ browser = 'edge', domain = 'bilibili.com' } = {}) {
  const normalizedBrowser = String(browser || '').trim().toLowerCase();
  if (!normalizedBrowser || normalizedBrowser === 'none') return '';

  const script = `
import sys
try:
    import browser_cookie3
except ModuleNotFoundError:
    sys.stderr.write('缺少 browser-cookie3，请运行：python3 -m pip install --user browser-cookie3')
    sys.exit(3)

browser = sys.argv[1]
domain = sys.argv[2]
loader = getattr(browser_cookie3, browser, None)
if loader is None:
    sys.stderr.write(f'browser-cookie3 不支持浏览器：{browser}')
    sys.exit(4)

cookie_jar = loader(domain_name=domain)
cookies = []
for cookie in cookie_jar:
    if domain in cookie.domain or cookie.domain.endswith('.' + domain):
        cookies.append(f'{cookie.name}={cookie.value}')
print('; '.join(cookies))
`;

  try {
    const { stdout } = await execFileAsync('python3', ['-c', script, normalizedBrowser, domain], {
      maxBuffer: 1024 * 1024 * 4,
      timeout: 20000,
    });
    return stdout.trim();
  } catch (error) {
    error.message = error.stderr?.trim() || error.message;
    throw error;
  }
}
