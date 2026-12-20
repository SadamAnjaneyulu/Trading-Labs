import { signOut } from "@/auth";
import { SettingsClient } from "@/components/SettingsClient";
import { PageHeader } from "@/components/ui";

export const metadata = { title: "Settings and backup" };

export default function Settings() {
  async function doSignOut() {
    "use server";
    await signOut({ redirectTo: "/" });
  }
  return (
    <>
      <PageHeader section="Account" title="Settings and backup">
        Your lab is stored in your account and only you can read it.
      </PageHeader>
      <SettingsClient signOutAction={doSignOut} />
    </>
  );
}
