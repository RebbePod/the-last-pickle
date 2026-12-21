export function appUrl(path) {
  return new URL(path.replace(/^\//u, ''), document.baseURI).href;
}
