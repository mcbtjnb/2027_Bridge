let cachedUrl;

export function corkTextureUrl() {
  if (cachedUrl !== undefined) return cachedUrl;
  if (typeof document === 'undefined') return '';
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 256;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';
  ctx.fillStyle = '#92704a';
  ctx.fillRect(0, 0, 256, 256);
  let seed = 83;
  const random = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  for (let i = 0; i < 4600; i++) {
    const light = random() > 0.5;
    ctx.fillStyle = light ? `rgba(218,181,126,${0.08 + random() * 0.2})` : `rgba(70,43,24,${0.08 + random() * 0.22})`;
    ctx.fillRect(random() * 256, random() * 256, 0.6 + random() * 2.6, 0.6 + random() * 2.2);
  }
  ctx.lineCap = 'round';
  for (let i = 0; i < 220; i++) {
    const x = random() * 256;
    const y = random() * 256;
    ctx.strokeStyle = `rgba(57,36,20,${0.05 + random() * 0.12})`;
    ctx.lineWidth = 0.4 + random() * 0.8;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.quadraticCurveTo(x + 3, y - 2, x + 4 + random() * 6, y + (random() - 0.5) * 5);
    ctx.stroke();
  }
  cachedUrl = canvas.toDataURL('image/png');
  return cachedUrl;
}
