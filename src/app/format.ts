export function errorText(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  if (typeof error === "object" && error !== null) {
    if ("message" in error && typeof (error as { message: unknown }).message === "string") {
      return (error as { message: string }).message;
    }
    const text = String(error);
    if (text !== "[object Object]") return text;
    try {
      const serialized = JSON.stringify(error);
      if (serialized !== undefined) return serialized;
    } catch {}
  }
  return String(error);
}

export const formatByteSize = (size: number): string =>
  size < 1024
    ? `${size} B`
    : size < 1024 * 1024
      ? `${(size / 1024).toFixed(1)} KB`
      : `${(size / (1024 * 1024)).toFixed(1)} MB`;
