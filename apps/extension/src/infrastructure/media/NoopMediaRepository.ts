import { MediaUnavailableError } from '../../application/ports/MediaPort';
import { MediaLibraryPort } from '../../application/usecases/media';

/** Used when no workspace folder is open — media saving is disabled. */
export class NoopMediaRepository implements MediaLibraryPort {
  readonly isAvailable = false;

  async save(_bytes: Uint8Array, _ext: string): Promise<string> {
    throw new MediaUnavailableError();
  }

  async listFiles(): Promise<string[]> {
    return [];
  }

  async listImageFiles(): Promise<string[]> {
    return [];
  }

  async trash(_name: string): Promise<void> {
    throw new MediaUnavailableError();
  }

  async trashImage(_name: string): Promise<void> {
    throw new MediaUnavailableError();
  }

  async moveToImages(_name: string): Promise<'moved' | 'exists'> {
    throw new MediaUnavailableError();
  }

  async insertInBoard(): Promise<'unchanged'> {
    throw new MediaUnavailableError();
  }
}
