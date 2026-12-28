import { api, type Draft } from "@/lib/api"

const MAX_SIDE = 2600 // plenty for reading a letter-size page, and quick enough on a phone

/** Reads a bill. PDFs carry their text and are read by the server; photos are read right here in the browser. */
export async function scanBill(household: number, file: File): Promise<{ draft: Draft; attachment: Blob }> {
  if (file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf"))
    return { draft: await api.scanPdf(household, file), attachment: file }
  const canvas = await toCanvas(file)
  const { readText } = await import("@/lib/ocr")
  const draft = await api.scanText(household, await readText(canvas, "block"))
  // redrawn, so where the photo was taken isn't kept with it
  const attachment = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Couldn’t save that picture"))), "image/jpeg", 0.85),
  )
  return { draft, attachment }
}

async function toCanvas(file: File): Promise<HTMLCanvasElement> {
  let image: ImageBitmap
  try {
    image = await createImageBitmap(file)
  } catch {
    throw new Error("Couldn’t open that file. Use a PDF, or a JPEG or PNG picture.")
  }
  const scale = Math.min(1, MAX_SIDE / Math.max(image.width, image.height))
  const canvas = document.createElement("canvas")
  canvas.width = Math.round(image.width * scale)
  canvas.height = Math.round(image.height * scale)
  canvas.getContext("2d")!.drawImage(image, 0, 0, canvas.width, canvas.height)
  image.close()
  return canvas
}
