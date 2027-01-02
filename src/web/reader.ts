// Prepares a bill for Vellum Reader in the browser: PDF pages and photos become small JPEGs.
// Re-drawing them also drops hidden photo data, such as where the picture was taken.
const MAX_SIDE = 1600, MAX_PAGES = 4;

const jpeg = (draw: (c: CanvasRenderingContext2D) => unknown, w: number, h: number) => {
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h));
  const x = c.getContext("2d")!;
  x.fillStyle = "#fff"; x.fillRect(0, 0, c.width, c.height);
  return Promise.resolve(draw(x)).then(() => c.toDataURL("image/jpeg", 0.85));
};

async function pdfPages(file: File): Promise<{ images: string[]; skipped: number }> {
  const lib = new URL("/pdf.min.mjs", location.origin).href; // loaded only when someone opens a PDF
  const pdfjs: any = await import(lib);
  pdfjs.GlobalWorkerOptions.workerSrc = "/pdf.worker.min.mjs";
  const task = pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()), isEvalSupported: false });
  const pdf = await task.promise.catch((e: any) => { throw new Error(e?.name === "PasswordException" ? "This PDF has a password. Remove it and try again." : "This PDF couldn't be opened."); });
  const images: string[] = [];
  for (let i = 1; i <= Math.min(pdf.numPages, MAX_PAGES); i++) {
    const page = await pdf.getPage(i);
    const v = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: MAX_SIDE / Math.max(v.width, v.height) });
    images.push(await jpeg((canvasContext) => page.render({ canvasContext, viewport }).promise, viewport.width, viewport.height));
  }
  const skipped = Math.max(0, pdf.numPages - MAX_PAGES);
  await task.destroy();
  return { images, skipped };
}

export async function pagesOf(file: File): Promise<{ images: string[]; skipped: number }> {
  if (file.size > 20_000_000) throw new Error("This file is over 20 MB. Try a smaller one.");
  if (file.type === "application/pdf" || /\.pdf$/i.test(file.name)) return pdfPages(file);
  const bmp = await createImageBitmap(file, { imageOrientation: "from-image" }).catch(() => { throw new Error("Choose a PDF, or a JPG, PNG or WebP photo."); });
  const s = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
  const images = [await jpeg((c) => c.drawImage(bmp, 0, 0, c.canvas.width, c.canvas.height), bmp.width * s, bmp.height * s)];
  bmp.close();
  return { images, skipped: 0 };
}
