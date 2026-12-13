export const PANORAMA_WORKING_MAX_DIMENSION = 1600;

// Render straight to the upload size so a live frame is JPEG-encoded once.
export function liveFrameSize(width: number, height: number, rotate: boolean) {
  const scale = Math.min(1, PANORAMA_WORKING_MAX_DIMENSION / Math.max(width, height));
  return {
    width: Math.max(1, Math.round((rotate ? height : width) * scale)),
    height: Math.max(1, Math.round((rotate ? width : height) * scale)),
  };
}

// Full-resolution patches keep this independent of the phone's preview size.
// One sharp patch is enough to avoid interrupting a mostly plain wall shot.
export function frameWarning(patches: ImageData[], pole: boolean): string {
  let peakDetail = 0, total = 0, pixels = 0;
  for (const { data, width, height } of patches) {
    const luma = new Uint8Array(width * height);
    for (let i = 0; i < luma.length; i++) {
      const j = i * 4;
      luma[i] = (77 * data[j] + 150 * data[j + 1] + 29 * data[j + 2]) >> 8;
      total += luma[i];
    }
    pixels += luma.length;
    let energy = 0;
    for (let y = 1; y < height - 1; y++) {
      for (let x = 1; x < width - 1; x++) {
        const i = y * width + x;
        const laplacian = 4 * luma[i] - luma[i - 1] - luma[i + 1] - luma[i - width] - luma[i + width];
        energy += laplacian * laplacian;
      }
    }
    peakDetail = Math.max(peakDetail, energy / ((width - 2) * (height - 2)));
  }
  if (!pixels) return "";
  if (total / pixels < 30) return "Very dark. Add light and hold still before retaking.";
  if (total / pixels > 235) return "Very bright. Reduce glare and check for visible detail.";
  if (!pole && peakDetail < 18) return "Little sharp detail. Hold still and include a corner or object from the previous view.";
  return "";
}

export function inspectLiveFrame(canvas: HTMLCanvasElement, pole: boolean): string {
  const size = Math.min(96, Math.floor(Math.min(canvas.width, canvas.height) / 4));
  if (size < 3) return "";
  const sample = document.createElement("canvas");
  const points = [[.5, .5], [.2, .2], [.8, .2], [.2, .8], [.8, .8]];
  sample.width = size * points.length;
  sample.height = size;
  const context = sample.getContext("2d", { willReadFrequently: true });
  if (!context) return "";
  const patches = points.map(([x, y], index) => {
    context.drawImage(canvas, Math.round(canvas.width * x - size / 2), Math.round(canvas.height * y - size / 2),
      size, size, index * size, 0, size, size);
    return context.getImageData(index * size, 0, size, size);
  });
  return frameWarning(patches, pole);
}
