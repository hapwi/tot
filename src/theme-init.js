// Classic same-origin script runs before the app stylesheet without weakening CSP.
try {
  const look = JSON.parse(localStorage.getItem('tot:look') || '{}');
  const dark = look.theme === 'dark' || (look.theme !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.classList.toggle('dark', dark);
  document.documentElement.style.colorScheme = dark ? 'dark' : 'light';
  if (['blue', 'violet', 'green', 'rose'].includes(look.color)) document.documentElement.dataset.totColor = look.color;
  if (dark) document.querySelector('meta[name="theme-color"]')?.setAttribute('content', '#18191c');
} catch { /* Unavailable storage uses system/default until the saved preferences load. */ }
