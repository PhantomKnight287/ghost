"use client";

import { useId } from "react";

import { Checkbox } from "@/components/ui/checkbox";

/** Some of a fixed set of options, each with what it covers. */
export function CheckboxList<T extends string>({
  legend,
  options,
  value,
  disabled,
  onChange,
}: {
  legend: string;
  options: readonly { value: T; label: string; description?: string }[];
  value: readonly T[];
  disabled?: boolean;
  onChange: (value: T[]) => void;
}) {
  const id = useId();
  return (
    <fieldset className="flex flex-col gap-3" disabled={disabled}>
      <legend className="mb-3 text-sm font-medium">{legend}</legend>
      {options.map((option) => (
        <label
          key={option.value}
          htmlFor={`${id}-${option.value}`}
          className="flex items-start gap-3 text-sm"
        >
          <Checkbox
            id={`${id}-${option.value}`}
            className="mt-0.5"
            checked={value.includes(option.value)}
            disabled={disabled}
            onCheckedChange={(checked) =>
              onChange(
                options
                  .map((each) => each.value)
                  .filter((each) =>
                    each === option.value
                      ? checked === true
                      : value.includes(each),
                  ),
              )
            }
          />
          <span className="flex flex-col gap-0.5">
            <span>{option.label}</span>
            {option.description && (
              <span className="text-muted-foreground">
                {option.description}
              </span>
            )}
          </span>
        </label>
      ))}
    </fieldset>
  );
}
