// Shared lightweight in-memory coordinator so OTA updates, background refetches
// and offline notices never interrupt active uploads or dirty transaction forms.
type Listener = () => void;

interface ActiveWorkState {
  uploads: number;
  dirtyForms: number;
  sessionExpiredNotice: string;
}

const listeners = new Set<Listener>();
let state: ActiveWorkState = {
  uploads: 0,
  dirtyForms: 0,
  sessionExpiredNotice: '',
};

function emit() {
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      /* ignore subscriber errors */
    }
  }
}

export const activeWork = {
  get: () => state,
  isBusy: () => state.uploads > 0 || state.dirtyForms > 0,
  isUploading: () => state.uploads > 0,
  subscribe(listener: Listener) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  enterUpload() {
    state = { ...state, uploads: state.uploads + 1 };
    emit();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      state = { ...state, uploads: Math.max(0, state.uploads - 1) };
      emit();
    };
  },
  enterDirtyForm() {
    state = { ...state, dirtyForms: state.dirtyForms + 1 };
    emit();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      state = { ...state, dirtyForms: Math.max(0, state.dirtyForms - 1) };
      emit();
    };
  },
  setSessionExpiredNotice(message: string) {
    if (state.sessionExpiredNotice === message) return;
    state = { ...state, sessionExpiredNotice: message };
    emit();
  },
  consumeSessionExpiredNotice() {
    const message = state.sessionExpiredNotice;
    if (message) {
      state = { ...state, sessionExpiredNotice: '' };
      emit();
    }
    return message;
  },
};
