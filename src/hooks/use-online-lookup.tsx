import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';

import {
  lookupInstrumentsOnline,
  type LookupLogEntry,
  type OnlineInstrument,
} from '@/utils/online-instrument-lookup';

// Согласие на онлайн-уточнение бумаг, кэш ответов и журнал отправок. Всё хранится только на устройстве.
// По умолчанию выключено; включается пользователем в настройках.

const STORAGE_KEY = '@stxtb/online-lookup/v1';
const MAX_LOG_ENTRIES = 50;

type StoredState = {
  enabled: boolean;
  instruments: Record<string, OnlineInstrument>;
  log: LookupLogEntry[];
};

type OnlineLookupContextValue = StoredState & {
  loading: boolean;
  setEnabled: (enabled: boolean) => void;
  /** Запросить бумаги, которых ещё нет в кэше. Ничего не делает, если уточнение выключено. */
  lookup: (keys: string[]) => void;
  clear: () => void;
};

const EMPTY_STATE: StoredState = { enabled: false, instruments: {}, log: [] };
const OnlineLookupContext = createContext<OnlineLookupContextValue | null>(null);

function parseStoredState(text: string | null): StoredState {
  if (!text) return EMPTY_STATE;
  try {
    const value = JSON.parse(text) as Partial<StoredState>;
    return {
      enabled: value.enabled === true,
      instruments: value.instruments && typeof value.instruments === 'object' ? value.instruments : {},
      log: Array.isArray(value.log) ? value.log.slice(-MAX_LOG_ENTRIES) : [],
    };
  } catch (error) {
    console.error('The saved online lookup data is invalid and will be ignored.', error);
    return EMPTY_STATE;
  }
}

export function OnlineLookupProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<StoredState>(EMPTY_STATE);
  const [loaded, setLoaded] = useState(false);
  const [loading, setLoading] = useState(false);
  // Ключи, запрошенные в этой сессии: при сетевой ошибке не повторяем запрос в цикле.
  const attempted = useRef(new Set<string>());
  // Актуальное состояние для колбэков (обновляется в save, без записи во время рендера).
  const stateRef = useRef(state);

  useEffect(() => {
    let active = true;
    AsyncStorage.getItem(STORAGE_KEY)
      .then((text) => {
        if (active) {
          const stored = parseStoredState(text);
          stateRef.current = stored;
          setState(stored);
        }
      })
      .catch((error: unknown) => console.error('Could not load the online lookup data.', error))
      .finally(() => {
        if (active) setLoaded(true);
      });
    return () => {
      active = false;
    };
  }, []);

  const save = useCallback((next: StoredState) => {
    stateRef.current = next;
    setState(next);
    AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(next)).catch((error: unknown) =>
      console.error('Could not save the online lookup data.', error)
    );
  }, []);

  const setEnabled = useCallback(
    (enabled: boolean) => {
      attempted.current.clear();
      save({ ...stateRef.current, enabled });
    },
    [save]
  );

  const clear = useCallback(() => {
    attempted.current.clear();
    save({ ...stateRef.current, instruments: {}, log: [] });
  }, [save]);

  const lookup = useCallback(
    (keys: string[]) => {
      const current = stateRef.current;
      if (!loaded || !current.enabled || loading) return;
      const pending = Array.from(new Set(keys)).filter(
        (key) => !current.instruments[key] && !attempted.current.has(key)
      );
      if (pending.length === 0) return;
      pending.forEach((key) => attempted.current.add(key));
      setLoading(true);
      lookupInstrumentsOnline(pending)
        .then((result) => {
          const latest = stateRef.current;
          save({
            ...latest,
            instruments: { ...latest.instruments, ...result.instruments },
            log: [...latest.log, ...result.log].slice(-MAX_LOG_ENTRIES),
          });
        })
        .catch((error: unknown) => console.error('Online instrument lookup failed.', error))
        .finally(() => setLoading(false));
    },
    [loaded, loading, save]
  );

  const value = useMemo(
    () => ({ ...state, loading, setEnabled, lookup, clear }),
    [state, loading, setEnabled, lookup, clear]
  );

  return <OnlineLookupContext.Provider value={value}>{children}</OnlineLookupContext.Provider>;
}

export function useOnlineLookup() {
  const context = useContext(OnlineLookupContext);
  if (!context) {
    throw new Error('useOnlineLookup must be used within OnlineLookupProvider.');
  }
  return context;
}
