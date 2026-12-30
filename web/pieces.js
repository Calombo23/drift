// The chess pieces, drawn as SVG
const SHAPE = {
  p: '<circle cx="22.5" cy="13.5" r="6"/><path d="M16.500 19.500h12l-2.500 3.500 4.500 12h-16l4.500-12z"/>',
  r: '<path d="M11.500 8h5.500v4h3V8h5v4h3V8h5.500v9l-4.500 3.500V31l3 4h-19l3-4V20.500L11.500 17z"/>',
  n: '<path d="M14 35c0-8 6.500-10 7-16.500l-6.500 4.500-4.500-1-1.500-4.500 8.500-8.500 1-4.500 4.500 3c9.500 1.500 14 11 11.500 27.500z"/><circle cx="19" cy="13.500" r="1.400" class="d"/>',
  b: '<circle cx="22.500" cy="7" r="2.800"/><path d="M22.500 10c6.500 4 8.500 9.500 6 14.500L26.500 27l3 8h-14l3-8-2-2.500c-2.500-5-.5-10.500 6-14.500z"/><path d="M25 15.500l-4.500 6" class="l"/>',
  q: '<path d="M9 12.500l6.500 8L17 9l5.500 10.500L28 9l1.500 11.500 6.500-8L32.500 31l1 4h-22l1-4z"/><circle cx="8.800" cy="11" r="2.300"/><circle cx="17" cy="7.500" r="2.300"/><circle cx="28" cy="7.500" r="2.300"/><circle cx="36.200" cy="11" r="2.300"/>',
  k: '<path d="M21 3.500h3v3h3v3h-3v4h-3v-4h-3v-3h3z"/><path d="M22.500 16c3-5.500 13-3.500 11.500 4.500-.8 4-4 6.500-4.500 10l1.500 4.500H14l1.500-4.500c-.5-3.500-3.700-6-4.500-10C9.500 12.500 19.500 10.500 22.500 16z"/>',
};
const piece = p => { const w = p < 'a', f = w ? '#ffffff' : '#0b2527', s = w ? '#0b2527' : '#e6fbf8'; return `<svg viewBox="0 0 45 45" aria-hidden="true"><g fill="${f}" stroke="${s}" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round">${SHAPE[p.toLowerCase()].replace('class="d"', `fill="${s}" stroke="none"`).replace('class="l"', 'fill="none"')}<path d="M10.500 35h24v5h-24z"/></g></svg>`; };
