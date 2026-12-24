// An email draft as a standard .eml file, built in the browser. The files stay
// between the user's private storage and the user's own device.
import { emailRecipients, isEmailAddress, type EmailContent } from "./email-contracts";

export type EmailAttachment = { name: string; type: string; bytes: Uint8Array };

/** Mail providers accept about 20 to 25 MB, and files grow by a third inside an email. */
export const MAX_ATTACHMENT_BYTES = 15 * 1024 * 1024;
export const MAX_ATTACHMENTS = 10;

const encoder = new TextEncoder();

function base64(bytes: Uint8Array) {
  let binary = "";
  for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  return btoa(binary);
}
const lines = (value: string) => value.replace(/.{76}(?=.)/g, "$&\r\n");

/** Header text in any language. A character is never split between two parts. */
export function headerText(value: string) {
  const text = value.replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
  if (/^[\x20-\x7e]*$/.test(text) && !text.includes("=?") && text.length <= 60) return text;
  const parts: string[] = [];
  let part = "";
  for (const character of text) {
    if (encoder.encode(part + character).length > 42) { parts.push(part); part = ""; }
    part += character;
  }
  if (part) parts.push(part);
  return parts.map(item => `=?UTF-8?B?${base64(encoder.encode(item))}?=`).join("\r\n ");
}

function fileNameParameters(name: string) {
  const clean = name.replace(/[\u0000-\u001f\u007f"\\/]+/g, "-");
  const plain = clean.normalize("NFKD").replace(/[^\x20-\x7e]+/g, "_");
  const encoded = encodeURIComponent(clean).replace(/['()*]/g, character => "%" + character.charCodeAt(0).toString(16).toUpperCase());
  return plain === clean ? [`filename="${clean}"`] : [`filename="${plain}"`, `filename*=UTF-8''${encoded}`];
}

const escapeHtml = (value: string) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** X-Unsent asks the mail program to open the file as a draft instead of a received email. */
export function buildEmailFile(content: EmailContent, sender: string, attachments: EmailAttachment[], id: string = crypto.randomUUID()) {
  const mixed = `aiask-mixed-${id}`, both = `aiask-text-${id}`;
  const to = emailRecipients(content.to).valid.join(",\r\n "), cc = emailRecipients(content.cc).valid.join(",\r\n ");
  const body = content.body.replace(/\r\n?/g, "\n");
  const text = (type: string, value: string) => [`Content-Type: ${type}; charset="utf-8"`, "Content-Transfer-Encoding: base64", "", lines(base64(encoder.encode(value)))];
  const html = `<html><body><div style="font-family:Calibri,Arial,sans-serif;font-size:11pt">${escapeHtml(body).replace(/\n/g, "<br>\r\n")}</div></body></html>`;
  return [
    "X-Unsent: 1",
    ...(isEmailAddress(sender) ? [`From: ${sender}`] : []), ...(to ? [`To: ${to}`] : []), ...(cc ? [`Cc: ${cc}`] : []),
    `Subject: ${headerText(content.subject)}`, "MIME-Version: 1.0", `Content-Type: multipart/mixed; boundary="${mixed}"`, "",
    `--${mixed}`, `Content-Type: multipart/alternative; boundary="${both}"`, "",
    `--${both}`, ...text("text/plain", body.replace(/\n/g, "\r\n")), `--${both}`, ...text("text/html", html), `--${both}--`,
    ...attachments.flatMap(({ name, type, bytes }) => [`--${mixed}`, `Content-Type: ${type}`, "Content-Transfer-Encoding: base64",
      `Content-Disposition: attachment;\r\n ${fileNameParameters(name).join(";\r\n ")}`, "", lines(base64(bytes))]),
    `--${mixed}--`, "",
  ].join("\r\n");
}

export function emailFileName(subject: string) {
  const base = [...subject.replace(/[\\/:*?"<>|\u0000-\u001f\u007f]+/g, "-")].slice(0, 80).join("").replace(/^[. ]+|[. ]+$/g, "") || "Email";
  return `${base}.eml`;
}
