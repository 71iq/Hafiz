import { cloneElement, forwardRef, isValidElement, type ReactElement, type ReactNode, type Ref } from "react";
import { Pressable, Text, type PressableProps, type PressableStateCallbackType, type ViewStyle } from "react-native";
import { cn } from "@/lib/utils";
import { useUIDirection, type Direction } from "@/lib/ui/direction";

const BUTTON_VARIANTS = {
  default: "bg-primary-accent",
  secondary: "bg-gold",
  outline: "bg-transparent",
  ghost: "bg-transparent",
  destructive: "bg-red-500",
} as const;

const BUTTON_SIZES = {
  default: "h-11 px-6 rounded-full",
  sm: "h-9 px-4 rounded-full",
  lg: "h-14 px-8 rounded-full",
  icon: "h-10 w-10 rounded-full",
} as const;

const BUTTON_TEXT_VARIANTS = {
  default: "text-white",
  secondary: "text-gold-dark",
  outline: "text-charcoal dark:text-neutral-200",
  ghost: "text-charcoal dark:text-neutral-200",
  destructive: "text-white",
} as const;

const BUTTON_TEXT_SIZES = {
  default: "text-base",
  sm: "text-sm",
  lg: "text-lg",
  icon: "text-base",
} as const;

type ButtonVariant = keyof typeof BUTTON_VARIANTS;
type ButtonSize = keyof typeof BUTTON_SIZES;

function composeRefs<T>(...refs: (Ref<T> | undefined)[]) {
  return (node: T | null) => {
    for (const ref of refs) {
      if (typeof ref === "function") ref(node);
      else if (ref != null) (ref as { current: T | null }).current = node;
    }
  };
}

function combineSlotStyles(slotStyle: unknown, childStyle: unknown): unknown {
  if (typeof slotStyle === "function" && typeof childStyle === "function") {
    return (state: PressableStateCallbackType) => [slotStyle(state), childStyle(state)];
  }
  if (typeof slotStyle === "function") {
    return (state: PressableStateCallbackType) => (childStyle ? [slotStyle(state), childStyle] : slotStyle(state));
  }
  if (typeof childStyle === "function") {
    return (state: PressableStateCallbackType) => (slotStyle ? [slotStyle, childStyle(state)] : childStyle(state));
  }
  if (slotStyle && childStyle) return [slotStyle, childStyle];
  return slotStyle ?? childStyle;
}

function mergeSlotProps(
  slotProps: Record<string, unknown>,
  childProps: Record<string, unknown>,
): Record<string, unknown> {
  const overrideProps: Record<string, unknown> = { ...childProps };
  for (const propName of Object.keys(childProps)) {
    const slotValue = slotProps[propName];
    const childValue = childProps[propName];
    if (/^on[A-Z]/.test(propName)) {
      if (typeof slotValue === "function" && typeof childValue === "function") {
        overrideProps[propName] = (...args: unknown[]) => {
          childValue(...args);
          slotValue(...args);
        };
      } else if (typeof slotValue === "function") {
        overrideProps[propName] = slotValue;
      }
    } else if (propName === "style") {
      overrideProps[propName] = combineSlotStyles(slotValue, childValue);
    } else if (propName === "className") {
      overrideProps[propName] = [slotValue, childValue].filter(Boolean).join(" ");
    }
  }
  return { ...slotProps, ...overrideProps };
}

type ButtonProps = PressableProps & {
  variant?: ButtonVariant | null;
  size?: ButtonSize | null;
  asChild?: boolean;
  label?: string;
  children?: ReactNode;
  dir?: Direction;
};

export const Button = forwardRef<any, ButtonProps>(
  (
    {
      variant,
      size,
      asChild,
      label,
      children,
      className,
      disabled,
      accessibilityRole,
      style,
      dir: explicitDir,
      ...props
    },
    ref,
  ) => {
    const dir = useUIDirection(explicitDir);
    const resolvedVariant = variant ?? "default";
    const resolvedSize = size ?? "default";
    const pressableProps = {
      className: cn(
        "flex-row items-center justify-center gap-2",
        BUTTON_VARIANTS[resolvedVariant],
        BUTTON_SIZES[resolvedSize],
        dir === "rtl" && "flex-row-reverse",
        className,
      ),
      disabled,
      accessibilityRole: accessibilityRole ?? (asChild ? undefined : "button"),
      style: (state: PressableStateCallbackType) => [
        {
          opacity: disabled ? 0.5 : 1,
          transform: [{ scale: state.pressed ? 0.98 : 1 }],
        } as ViewStyle,
        typeof style === "function" ? style(state) : style,
      ],
      ...props,
    };

    if (asChild) {
      if (!isValidElement(children)) return null;
      const child = children as ReactElement<Record<string, unknown> & { ref?: Ref<unknown> }>;
      const { ref: childRef, ...childProps } = child.props ?? {};
      return cloneElement(child, {
        ...mergeSlotProps(pressableProps, childProps),
        ref: ref ? composeRefs(ref, childRef) : childRef,
      });
    }

    return (
      <Pressable ref={ref} {...pressableProps}>
        {children ?? (
          <Text
            className={cn(
              "font-manrope-semibold text-center",
              BUTTON_TEXT_VARIANTS[resolvedVariant],
              BUTTON_TEXT_SIZES[resolvedSize],
            )}
            style={{ writingDirection: dir }}
          >
            {label}
          </Text>
        )}
      </Pressable>
    );
  },
);

Button.displayName = "Button";
