import { cookies } from "next/headers";

import { QuickTalk } from "@/components/QuickTalk";
import { SESSION_COOKIE, verifySession } from "@/lib/server/auth";

export const dynamic = "force-dynamic";

export default async function Page() {
  // Decide on the server whether to show the passcode screen, so an unlocked
  // visitor does not see it flash on load.
  const jar = await cookies();
  const unlocked = verifySession(
    jar.get(SESSION_COOKIE)?.value,
    process.env.QUICKTALK_SESSION_SECRET,
    process.env.QUICKTALK_PASSCODE,
  );
  return <QuickTalk initialUnlocked={unlocked} />;
}
