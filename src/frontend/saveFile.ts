// A file the app made, handed to the browser to save: a link to the bytes,
// clicked for the user. The browser puts it in its downloads folder; the
// desktop app asks where to save it.

/** The file name a `Content-Disposition` header gives, the UTF-8 form first. */
export function dispositionFileName(header: string | null): string | null {
  if (!header) return null;
  const encoded = header.match(/filename\*=UTF-8''([^;]+)/i);
  if (encoded) {
    try {
      return decodeURIComponent(encoded[1]!.trim());
    } catch {
      // Not percent-encoding after all: the plain form below.
    }
  }
  const plain = header.match(/filename="([^"]*)"/i);
  return plain ? plain[1]! : null;
}

/** Save `blob` as `name`. */
export function saveBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.style.display = "none";
  document.body.appendChild(link);
  link.click();
  link.remove();
  // The download reads the url once it starts; long after that it is let go.
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
