// shadcn/ui primitives adapted to Loom's existing control styles.
import type { ComponentProps } from "react";
import { Slot } from "radix-ui";
import { cva, type VariantProps } from "class-variance-authority";
import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

function cn(...values: ClassValue[]) {
  return twMerge(clsx(values));
}

const button = cva("", {
  variants: {
    variant: {
      default: "lm-btn",
      primary: "lm-btn lm-btn-primary",
      destructive: "lm-btn lm-btn-destructive",
      ghost: "lm-btn lm-btn-ghost",
      custom: "",
    },
    size: { sm: "lm-btn-sm", default: "" },
  },
  defaultVariants: { variant: "default" },
});

export function Button({
  asChild,
  variant,
  size,
  className,
  ...props
}: ComponentProps<"button"> &
  VariantProps<typeof button> & { asChild?: boolean }) {
  const Control = asChild ? Slot.Root : "button";
  return (
    <Control
      data-slot="button"
      className={cn(button({ variant, size }), className)}
      {...props}
    />
  );
}

export function Input({ className, ...props }: ComponentProps<"input">) {
  return <input data-slot="input" className={cn(className)} {...props} />;
}
