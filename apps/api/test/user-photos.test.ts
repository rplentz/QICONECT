import { rm } from "node:fs/promises";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { readUserPhoto, saveUserPhoto } from "../src/services/user-photos.js";

describe("saveUserPhoto", () => {
  it("rejects image data whose content does not match the declared format", async () => {
    await expect(saveUserPhoto(1, "data:image/png;base64,ZmFrZQ=="))
      .rejects.toMatchObject({ code: "INVALID_PHOTO" });
  });

  it("stores and reads a supported image using the user's relative path", async () => {
    const userId = 987654321;
    const photoPath = `user-photos/${userId}.image`;
    try {
      expect(await saveUserPhoto(userId, "data:image/jpeg;base64,/9j/")).toBe(photoPath);
      const photo = await readUserPhoto(photoPath, userId);
      expect(photo.contentType).toBe("image/jpeg");
      expect(photo.buffer.equals(Buffer.from([0xff, 0xd8, 0xff]))).toBe(true);
    } finally {
      await rm(resolve(process.cwd(), "data", photoPath), { force: true });
    }
  });
});
