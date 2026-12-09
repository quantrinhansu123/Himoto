import {
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
  type Ref,
} from "react";
import {
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  TextInput,
  type ScrollViewInstance,
} from "react-native";
import { HeaderHeightContext } from "expo-router/react-navigation";
import { KeyboardScrollContext } from "./form-fields";

type Props = ComponentProps<typeof ScrollView> & {
  ref?: Ref<ScrollViewInstance>;
  footer?: ReactNode;
  inModal?: boolean;
  extraBottomPadding?: number;
};

export function useSafeHeaderHeight(inModal = false) {
  const headerHeight = useContext(HeaderHeightContext) ?? 0;
  return inModal ? 0 : headerHeight;
}

export function KeyboardFormScrollView({
  children,
  onScroll,
  ref,
  footer,
  inModal = false,
  extraBottomPadding = 32,
  contentContainerStyle,
  ...props
}: Props) {
  const headerHeight = useSafeHeaderHeight(inModal);
  const inner = useRef<ScrollViewInstance>(null);
  const offset = useRef(0);
  const keyboardTop = useRef<number | null>(null);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const [keyboardOpen, setKeyboardOpen] = useState(false);

  const clearTimers = useCallback(() => {
    for (const timer of timers.current) clearTimeout(timer);
    timers.current = [];
  }, []);

  const reveal = useCallback((explicitTarget?: unknown) => {
    const scrollView = inner.current;
    const focused =
      (explicitTarget && typeof explicitTarget === "object" && "measureInWindow" in explicitTarget
        ? (explicitTarget as { measureInWindow: (cb: (x: number, y: number, w: number, h: number) => void) => void })
        : null) ?? TextInput.State.currentlyFocusedInput();
    if (!scrollView || !focused || typeof focused.measureInWindow !== "function") return;
    scrollView.measureInWindow((_sx, sy, _sw, sh) => {
      if (!sh) return;
      focused.measureInWindow((_fx, fy, _fw, fh) => {
        if (!fh) return;
        const viewportBottom =
          keyboardTop.current !== null
            ? Math.min(sy + sh, keyboardTop.current)
            : sy + sh;
        const safeBottom = viewportBottom - 20;
        const safeTop = sy + 16;
        if (fy + fh > safeBottom) {
          scrollView.scrollTo({
            y: Math.max(0, offset.current + (fy + fh - safeBottom)),
            animated: true,
          });
        } else if (fy < safeTop) {
          scrollView.scrollTo({
            y: Math.max(0, offset.current - (safeTop - fy)),
            animated: true,
          });
        }
      });
    });
  }, []);

  const scheduleReveal = useCallback(
    (explicitTarget?: unknown) => {
      clearTimers();
      requestAnimationFrame(() => reveal(explicitTarget));
      timers.current.push(
        setTimeout(() => reveal(explicitTarget), 140),
        setTimeout(() => reveal(explicitTarget), 300),
      );
    },
    [clearTimers, reveal],
  );

  useEffect(() => {
    const showEvent = Platform.OS === "ios" ? "keyboardWillShow" : "keyboardDidShow";
    const hideEvent = Platform.OS === "ios" ? "keyboardWillHide" : "keyboardDidHide";
    const onShow = (event: { endCoordinates?: { screenY?: number } }) => {
      const screenY = event.endCoordinates?.screenY;
      keyboardTop.current = typeof screenY === "number" && screenY > 0 ? screenY : null;
      setKeyboardOpen(true);
      scheduleReveal();
    };
    const onDidShow = (event: { endCoordinates?: { screenY?: number } }) => {
      const screenY = event.endCoordinates?.screenY;
      keyboardTop.current = typeof screenY === "number" && screenY > 0 ? screenY : null;
      setKeyboardOpen(true);
      reveal();
    };
    const onHide = () => {
      keyboardTop.current = null;
      setKeyboardOpen(false);
      clearTimers();
    };
    const s1 = Keyboard.addListener(showEvent, onShow);
    const s2 = Platform.OS === "ios" ? Keyboard.addListener("keyboardDidShow", onDidShow) : null;
    const s3 = Keyboard.addListener(hideEvent, onHide);
    return () => {
      s1.remove();
      s2?.remove();
      s3.remove();
      clearTimers();
    };
  }, [clearTimers, reveal, scheduleReveal]);

  const setRef = useCallback(
    (node: ScrollViewInstance | null) => {
      inner.current = node;
      if (typeof ref === "function") ref(node);
      else if (ref) (ref as { current: ScrollViewInstance | null }).current = node;
    },
    [ref],
  );

  return (
    <KeyboardAvoidingView
      style={{ flex: 1 }}
      behavior={Platform.OS === "ios" ? "padding" : "height"}
      keyboardVerticalOffset={headerHeight}
    >
      <KeyboardScrollContext.Provider value={scheduleReveal}>
        <ScrollView
          {...props}
          ref={setRef}
          keyboardShouldPersistTaps={props.keyboardShouldPersistTaps ?? "handled"}
          scrollEventThrottle={16}
          contentContainerStyle={[
            contentContainerStyle,
            keyboardOpen ? { paddingBottom: extraBottomPadding + 24 } : null,
          ]}
          onScroll={(event) => {
            offset.current = event.nativeEvent.contentOffset.y;
            onScroll?.(event);
          }}
        >
          {children}
        </ScrollView>
      </KeyboardScrollContext.Provider>
      {footer}
    </KeyboardAvoidingView>
  );
}
