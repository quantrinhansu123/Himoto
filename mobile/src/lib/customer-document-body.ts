import type { RecordMediaPhoto } from './record-media-photo';

export async function customerDocumentBody(photos: RecordMediaPhoto[]): Promise<FormData> {
  const body = new FormData();
  for (let index = 0; index < photos.length; index++) {
    const photo = photos[index];
    const raw = new Uint8Array(await photo.bytes());
    body.append(
      'photos',
      {
        uri: photo.uri,
        name: `document-${index + 1}.jpg`,
        type: 'image/jpeg',
        bytes: async () => raw,
      } as unknown as Blob,
    );
  }
  return body;
}
