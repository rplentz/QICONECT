import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { HttpError } from "../utils/http-error.js";

const dataDirectory = fileURLToPath(new URL("../../../../data/", import.meta.url));
const maxPhotoSize = 5 * 1024 * 1024;

function getImageType(buffer: Buffer): string | undefined {
  if (buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return "image/png";
  }
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return "image/jpeg";
  if (buffer.toString("ascii", 0, 4) === "RIFF" && buffer.toString("ascii", 8, 12) === "WEBP") {
    return "image/webp";
  }
  return undefined;
}

function getUserPhotoFile(photoPath: string, userId: number): string {
  if (photoPath !== `user-photos/${userId}.image`) {
    throw new HttpError(500, "INVALID_USER_PHOTO_PATH", "O caminho da foto do usuário é inválido.");
  }
  return resolve(dataDirectory, photoPath);
}

export async function saveUserPhoto(userId: number, dataUrl: string): Promise<string> {
  const match = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(dataUrl);
  if (!match) throw new HttpError(400, "INVALID_PHOTO", "Envie uma imagem PNG, JPEG ou WebP válida.");

  const buffer = Buffer.from(match[2], "base64");
  if (buffer.length === 0 || buffer.length > maxPhotoSize) {
    throw new HttpError(400, "INVALID_PHOTO_SIZE", "A foto deve ter no máximo 5 MB.");
  }
  const contentType = getImageType(buffer);
  if (contentType !== `image/${match[1]}`) {
    throw new HttpError(400, "INVALID_PHOTO", "O conteúdo do arquivo não corresponde ao formato da imagem.");
  }

  const photoPath = `user-photos/${userId}.image`;
  const destination = getUserPhotoFile(photoPath, userId);
  await mkdir(dirname(destination), { recursive: true });
  const temporary = `${destination}.${randomUUID()}.tmp`;
  await writeFile(temporary, buffer, { flag: "wx" });
  try {
    await rename(temporary, destination);
  } catch (error) {
    await unlink(temporary);
    throw error;
  }
  return photoPath;
}

export async function readUserPhoto(photoPath: string, userId: number): Promise<{ buffer: Buffer; contentType: string }> {
  let buffer: Buffer;
  try {
    buffer = await readFile(getUserPhotoFile(photoPath, userId));
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT") {
      throw new HttpError(404, "PHOTO_NOT_FOUND", "Foto do usuário não encontrada.");
    }
    throw error;
  }
  const contentType = getImageType(buffer);
  if (!contentType) throw new HttpError(500, "INVALID_USER_PHOTO", "O arquivo salvo não é uma imagem válida.");
  return { buffer, contentType };
}
