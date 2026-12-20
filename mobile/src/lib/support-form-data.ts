import type { RecordMediaPhoto } from './record-media-photo';

export async function supportFormData(
  fields: Record<string, string>,
  photo?: RecordMediaPhoto,
  images: RecordMediaPhoto[] = [],
  photoField = 'photo',
): Promise<FormData> {
  const body = new FormData();
  for (const [key, value] of Object.entries(fields)) body.append(key, value);
  if (photo) {
    const raw = new Uint8Array(await photo.bytes());
    body.append(
      photoField,
      {
        uri: photo.uri,
        name: photoField === 'photo' ? 'attendance.jpg' : 'evidence.jpg',
        type: 'image/jpeg',
        bytes: async () => raw,
      } as unknown as Blob,
    );
  }
  for (let index = 0; index < images.length; index++) {
    const image = images[index];
    const raw = new Uint8Array(await image.bytes());
    body.append(
      'images',
      {
        uri: image.uri,
        name: `image-${index + 1}.jpg`,
        type: 'image/jpeg',
        bytes: async () => raw,
      } as unknown as Blob,
    );
  }
  return body;
}
