"use client";

import { getFormFieldErrors } from "@better-auth-ui/core";
import type { UsernameAuthClient } from "@better-auth-ui/core/plugins/username";
import { useAuth, useAuthPlugin } from "@better-auth-ui/react";
import { useIsUsernameAvailable } from "@better-auth-ui/react/plugins/username";
import { useDebouncer } from "@tanstack/react-pacer";
import { Check, X } from "lucide-react";
import { useState } from "react";
import type { AdditionalFieldProps } from "@/components/auth/additional-field";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@/components/ui/field";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group";
import { Spinner } from "@/components/ui/spinner";
import { usernamePlugin } from "@/lib/auth/username-plugin";

/** What the API accepts in a username. */
const USERNAME_PATTERN = "[A-Za-z0-9_.]+";
const USERNAME = new RegExp(`^${USERNAME_PATTERN}$`);

const USERNAME_RULE = "Use letters, numbers, underscores and periods only.";

/** Renderer for the `username` additional field. Owns availability checking, length and character limits, and visual indicators. */
export function UsernameField({
  name,
  field,
  value,
  onBlur,
  onChange,
  isInvalid,
  errors,
  isPending,
}: AdditionalFieldProps) {
  const { authClient, localization: authLocalization } =
    useAuth<UsernameAuthClient>();
  const {
    localization,
    minUsernameLength,
    maxUsernameLength,
    isUsernameAvailable: checkAvailability,
  } = useAuthPlugin(usernamePlugin);

  const currentUsername = String(field.defaultValue ?? "");
  const username = typeof value === "string" ? value : "";
  const [nativeError, setNativeError] = useState<string>();
  const fieldErrors = getFormFieldErrors(errors ?? []);
  const isMalformed = username !== "" && !USERNAME.test(username);

  const {
    mutate: requestAvailability,
    data: availability,
    error: availabilityError,
    reset: resetAvailability,
  } = useIsUsernameAvailable(authClient, {
    onError: () => {},
  });

  const debouncer = useDebouncer(
    (next: string) => {
      const trimmed = next.trim();
      if (
        trimmed.length < minUsernameLength ||
        !USERNAME.test(trimmed) ||
        trimmed === currentUsername
      ) {
        resetAvailability();
        return;
      }

      requestAvailability({ username: trimmed });
    },
    { wait: 500 },
  );

  function handleChange(next: string) {
    onChange(next || null);
    setNativeError(undefined);
    resetAvailability();

    if (checkAvailability) {
      debouncer.maybeExecute(next);
    }
  }

  const isTaken = availability?.available === false;
  const errorMessage =
    nativeError ??
    (isMalformed
      ? USERNAME_RULE
      : isTaken
        ? localization.usernameTaken
        : undefined);
  const showsError = isInvalid || !!errorMessage;

  const isCheckingAvailability =
    !!checkAvailability &&
    !isMalformed &&
    username.length >= minUsernameLength &&
    username !== currentUsername;

  return (
    <Field data-invalid={showsError}>
      <FieldLabel htmlFor={name}>{field.label}</FieldLabel>

      <InputGroup>
        <InputGroupInput
          id={name}
          name={name}
          type="text"
          autoComplete="username"
          minLength={minUsernameLength}
          maxLength={maxUsernameLength}
          pattern={USERNAME_PATTERN}
          disabled={isPending}
          required={field.required}
          readOnly={field.readOnly}
          value={username}
          onBlur={onBlur}
          onChange={(e) => handleChange(e.target.value)}
          onInvalid={(e) => {
            e.preventDefault();
            const el = e.target as HTMLInputElement;
            const msg = el.validity.valueMissing
              ? authLocalization.auth.fieldRequired
              : el.validity.patternMismatch
                ? USERNAME_RULE
                : el.validity.tooShort
                  ? authLocalization.auth.tooShort.replace(
                      "{{min}}",
                      String(minUsernameLength),
                    )
                  : authLocalization.auth.tooLong.replace(
                      "{{max}}",
                      String(maxUsernameLength),
                    );
            setNativeError(msg);
          }}
          aria-invalid={showsError}
          placeholder={field.placeholder}
        />

        {isCheckingAvailability && (
          <InputGroupAddon
            align="inline-end"
            aria-label={
              availability?.available
                ? localization.usernameAvailable
                : isTaken
                  ? localization.usernameTaken
                  : undefined
            }
          >
            {availability?.available ? (
              <Check className="size-4 text-foreground" />
            ) : availabilityError || isTaken ? (
              <X className="size-4 text-destructive" />
            ) : (
              <Spinner />
            )}
          </InputGroupAddon>
        )}
      </InputGroup>

      <FieldError errors={fieldErrors}>{errorMessage}</FieldError>
      {!showsError && (
        <FieldDescription>
          {minUsernameLength} to {maxUsernameLength} letters, numbers,
          underscores or periods.
        </FieldDescription>
      )}
    </Field>
  );
}
