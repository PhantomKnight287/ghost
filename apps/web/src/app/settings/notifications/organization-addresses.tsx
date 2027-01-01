"use client";

import { useAction } from "next-safe-action/hooks";
import { toast } from "sonner";

import { Link } from "@/components/link";
import { setNotificationAddress } from "@/components/notifications/actions";
import { Card } from "@/components/ui/card";
import { Field, FieldLabel } from "@/components/ui/field";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { components } from "@/lib/api/v1";

// Radix refuses an empty value, and no address has this id.
const ACCOUNT = "account";

export function OrganizationAddresses({
  addresses,
  emails,
}: {
  addresses: components["schemas"]["NotificationAddressDTO"][];
  emails: components["schemas"]["UserEmailDTO"][];
}) {
  const { execute, isExecuting } = useAction(setNotificationAddress, {
    onSuccess: () => toast.success("Address saved"),
    onError: ({ error }) =>
      toast.error(error.serverError ?? "Could not save this address."),
  });
  const primary = emails.find((email) => email.primary);

  return (
    <section className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h2 className="text-sm font-semibold">Organization email</h2>
        <p className="text-sm text-muted-foreground">
          Where email about each organization&apos;s repositories goes. Add and
          verify addresses in your{" "}
          <Link
            href="/settings/account"
            className="underline underline-offset-4 hover:text-foreground"
          >
            account settings
          </Link>
          .
        </p>
      </div>
      <Card className="flex flex-col gap-5 px-6 py-5">
        {addresses.map(({ organization, organizationName, emailId }) => (
          <Field key={organization} orientation="responsive">
            <FieldLabel htmlFor={`address-${organization}`}>
              {organizationName}
            </FieldLabel>
            <Select
              value={emailId ?? ACCOUNT}
              disabled={isExecuting}
              onValueChange={(next) =>
                execute({
                  organization,
                  emailId: next === ACCOUNT ? null : next,
                })
              }
            >
              <SelectTrigger
                id={`address-${organization}`}
                className="w-full sm:w-72"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ACCOUNT}>
                  {primary?.email ?? "Account address"}
                </SelectItem>
                {emails
                  .filter((email) => !email.primary && email.verified)
                  .map((email) => (
                    <SelectItem key={email.id} value={email.id}>
                      {email.email}
                    </SelectItem>
                  ))}
              </SelectContent>
            </Select>
          </Field>
        ))}
      </Card>
    </section>
  );
}
