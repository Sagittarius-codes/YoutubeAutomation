import sharp from "sharp";

/**
 * Builds the click image, not just a still from the video.
 *
 * The hero frame alone does not work as a thumbnail: in a vertical feed it is shown
 * small, and a photograph with a horizon and a caption band reads as texture at that
 * size. Words are what the eye locks onto, so the title is burned on large, with a
 * scrim underneath it so the text holds contrast whatever the photo is doing.
 *
 * This runs in the pipeline rather than in the Remotion render because a thumbnail is
 * a still, and rasterising one PNG is far cheaper than another render pass.
 */

const WIDTH = 1080;
const HEIGHT = 1920;
const PAD = 72;
const USABLE = WIDTH - PAD * 2;

/** Rough advance widths for a heavy grotesque, as a fraction of the font size. */
function advance(char: string): number {
  if (char === " ") return 0.27;
  if (/[ilj.,'’!:;|]/.test(char)) return 0.3;
  if (/[mwMW]/.test(char)) return 0.92;
  if (/[0-9]/.test(char)) return 0.6;
  if (/[A-Z]/.test(char)) return 0.66;
  return 0.55;
}

function estimateWidth(text: string, size: number): number {
  let total = 0;
  for (const char of text) total += advance(char) * size;
  return total;
}

/**
 * Greedy word wrap at a fixed font size, then one uniform scale-down if the longest
 * line overflows. Scaling the whole block keeps every line the same size, which is
 * what makes a burned-in title look designed rather than fitted.
 */
function layout(title: string, size: number, maxLines: number): { lines: string[]; size: number } {
  const words = title.replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
  const lines: string[] = [];
  let current = "";

  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (estimateWidth(candidate, size) <= USABLE || !current) {
      current = candidate;
    } else {
      lines.push(current);
      current = word;
    }
  }
  if (current) lines.push(current);

  // Too many lines means the type is too large for the headline to sit on one block.
  if (lines.length > maxLines) {
    return layout(title, Math.round(size * 0.88), maxLines);
  }

  const widest = Math.max(...lines.map((line) => estimateWidth(line, size)));
  const fitted = widest > USABLE ? Math.round(size * (USABLE / widest)) : size;
  return { lines, size: fitted };
}

function escapeXml(text: string): string {
  return text.replace(/[&<>"']/g, (char) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[char] ?? char,
  );
}

/** Heavy system fonts, in the order YouTube's own thumbnails tend to use them. */
const FONT_STACK = "Impact, 'Arial Black', 'Segoe UI Black', Arial, sans-serif";

/** Normalises a title into the headline that gets burned on, then lays it out. */
export function planThumbnail(title: string): { lines: string[]; size: number } {
  const headline = title.replace(/^["“]|["”]$/g, "").trim() || "LogicWeird";
  return layout(headline.toUpperCase(), 132, 4);
}

function overlaySvg(title: string, accent: string): { svg: string; usedSize: number; usedLines: string[] } {
  const { lines, size } = planThumbnail(title);
  const lineHeight = size * 1.06;
  const blockHeight = lines.length * lineHeight;

  // Anchor the block so it sits above the bottom third, where the Shorts UI covers
  // the frame with title, channel and action buttons.
  const bottom = HEIGHT - 330;
  const top = bottom - blockHeight;
  const barY = top - 44;

  const text = lines
    .map((line, index) => {
      const y = top + lineHeight * (index + 0.78);
      // YouTube draws its own title over the frame; a hard shadow keeps ours
      // readable even where the scrim has faded.
      return `<text x="${PAD}" y="${y.toFixed(1)}" font-family="${FONT_STACK}" font-size="${size}" font-weight="900" fill="#ffffff" stroke="#000000" stroke-width="${Math.max(4, size * 0.045)}" paint-order="stroke" stroke-linejoin="round" letter-spacing="-1">${escapeXml(line)}</text>`;
    })
    .join("\n");

  const svg = `<svg width="${WIDTH}" height="${HEIGHT}" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="scrim" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#000000" stop-opacity="0"/>
      <stop offset="0.45" stop-color="#000000" stop-opacity="0.45"/>
      <stop offset="0.72" stop-color="#000000" stop-opacity="0.82"/>
      <stop offset="1" stop-color="#000000" stop-opacity="0.94"/>
    </linearGradient>
  </defs>
  <rect x="0" y="${Math.round(HEIGHT * 0.42)}" width="${WIDTH}" height="${Math.round(HEIGHT * 0.58)}" fill="url(#scrim)"/>
  <rect x="${PAD}" y="${Math.round(barY)}" width="${Math.round(size * 1.6)}" height="${Math.max(8, Math.round(size * 0.1))}" rx="4" fill="${accent}"/>
  ${text}
</svg>`;
  return { svg, usedSize: size, usedLines: lines };
}

export type ThumbnailResult = { file: string; lines: string[]; fontSize: number };

/**
 * Composites the hero still with the headline and writes a 1080x1920 JPEG.
 * A title too long for four lines at the smallest sensible size is truncated rather
 * than shrunk into illegibility.
 */
export async function makeThumbnail(
  coverFile: string,
  outFile: string,
  title: string,
  accent: string,
): Promise<ThumbnailResult> {
  const { svg, usedSize, usedLines } = overlaySvg(title, accent);

  await sharp(coverFile)
    .resize(WIDTH, HEIGHT, { fit: "cover", position: "attention" })
    .composite([{ input: Buffer.from(svg), top: 0, left: 0 }])
    .jpeg({ quality: 90, mozjpeg: true, chromaSubsampling: "4:4:4" })
    .toFile(outFile);

  return { file: outFile, lines: usedLines, fontSize: usedSize };
}
