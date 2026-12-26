/** How many files or photos one message can carry. */
export const MAX_ATTACHED_FILES = 6;

type Saved = { id: string };

/** Cameras name every photo "image.jpg". Numbers keep them apart in the message and in Files. */
function withOwnName(file: File, taken: Set<string>) {
  if (!taken.has(file.name.toLowerCase())) return file;
  const [, base, extension] = /^(.*?)(\.[^.]*)?$/.exec(file.name) ?? [];
  for (let number = 2; ; number++) {
    const name = `${base} (${number})${extension ?? ""}`;
    if (!taken.has(name.toLowerCase())) return new File([file], name, { type: file.type, lastModified: file.lastModified });
  }
}

/** Files on the clipboard. Text wins: cells copied from Excel also carry a picture of themselves. */
export function pastedFiles(data: Pick<DataTransfer, "files" | "getData">, label: string, now: Date): File[] {
  if (data.getData("text/plain").trim()) return [];
  const two = (value: number) => String(value).padStart(2, "0");
  const time = `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())} ${two(now.getHours())}.${two(now.getMinutes())}`;
  // The browser calls every screenshot "image.png".
  return [...data.files].map(file => /^image\.\w+$/i.test(file.name) ? new File([file], `${label} ${time}${file.name.slice(5)}`, { type: file.type, lastModified: file.lastModified }) : file);
}

/** Add files to the ones already chosen, without repeats and up to the limit. */
export function addAttachments<T extends Saved>(current: ReadonlyArray<File | T>, added: ReadonlyArray<File | T>) {
  const list = [...current];
  let left = 0;
  for (const item of added) {
    const repeated = list.some(known => item instanceof File
      // A renamed photo keeps its size and time, so choosing it again is still recognized.
      ? known instanceof File && known.size === item.size && known.lastModified === item.lastModified && known.type === item.type
      : !(known instanceof File) && known.id === item.id);
    if (repeated) continue;
    if (list.length >= MAX_ATTACHED_FILES) { left++; continue; }
    list.push(item instanceof File ? withOwnName(item, new Set(list.flatMap(known => known instanceof File ? [known.name.toLowerCase()] : []))) : item);
  }
  return { list, left };
}
