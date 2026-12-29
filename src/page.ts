/** The few pages that people open in a browser. */

/** `body` is HTML, so anything in it that came from outside needs `escapeHtml`. */
export function page(title: string, body: string, status = 200, headers = new Headers()): Response {
  headers.set('Content-Type', 'text/html; charset=utf-8');
  headers.set('Cache-Control', 'no-store');
  // There's no `form-action`, because browsers would apply it to the way back to the app.
  headers.set(
    'Content-Security-Policy',
    "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
  );
  const html = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width">
<title>${escapeHtml(title)}</title>
<style>
  :root { color-scheme: light dark }
  body { font: 16px/1.5 system-ui; max-width: 34rem; margin: 3rem auto; padding: 0 1rem }
  h1 { font-size: 1.5rem; line-height: 1.25 }
  label { display: block; margin: 1rem 0 }
  fieldset { margin: 1rem 0; border: 1px solid #8886; border-radius: .5rem }
  fieldset label { margin: .4rem 0 }
  legend { font-weight: 600; padding: 0 .3rem }
  select, input[type=file] { display: block; font: inherit; margin-top: .25rem; max-width: 100% }
  button { font: inherit; padding: .4rem 1rem; margin-right: .5rem }
  li { margin: 1rem 0 }
</style>
<h1>${escapeHtml(title)}</h1>
${body}
</html>`;
  return new Response(html, { status, headers });
}

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);
}
