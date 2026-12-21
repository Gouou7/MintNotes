import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { LockKeyhole, UserRound, UserRoundPlus } from "lucide-react";
import { AppIcon } from "../../components/AppIcon";
import { hasDevicePin, requiresDeviceUnlock } from "../../crypto/deviceUnlock";
import { useI18n } from "../../i18n";
import type { DeviceUnlockCredential } from "../../storage/database";
import type { AuthEndpoint, User } from "../../types";
import { AuthBackButton } from "./AuthBackButton";

export interface AccountOption {
  user: User;
  endpoint: AuthEndpoint;
  credential: DeviceUnlockCredential | null;
}

interface AccountListProps {
  accounts: AccountOption[];
  currentId: string | null;
  busy: boolean;
  onChoose(account: AccountOption): void;
}

export function AccountList({ accounts, currentId, currentAvatarUrl, busy, onChoose }: AccountListProps & { currentAvatarUrl?: string | null }) {
  const { locale, t } = useI18n();
  const sortedAccounts = [...accounts].sort((a, b) =>
    a.user.displayName.localeCompare(b.user.displayName, locale, { sensitivity: "accent" })
    || a.user.username.localeCompare(b.user.username, locale)
  );
  return <div className="account-picker-list">
    {sortedAccounts.map((account) => {
      const isCurrent = account.user.id === currentId;
      return <Button variant="ghost" key={account.user.id} className="account-picker-row" type="button"
        aria-current={isCurrent || undefined} disabled={busy} onClick={() => onChoose(account)}>
        {isCurrent && currentAvatarUrl
          ? <Avatar className="account-picker-avatar">
              <AvatarImage src={currentAvatarUrl} alt="" />
              <AvatarFallback><AppIcon icon={UserRound} /></AvatarFallback>
            </Avatar>
          : <AppIcon icon={UserRound} />}
        <span className="account-picker-name">{account.user.displayName}</span>
        {isCurrent && <small className="account-picker-current">{t("account.current")}</small>}
        {requiresDeviceUnlock(account.credential) && <span className="account-picker-pin" role="img"
          aria-label={t(hasDevicePin(account.credential) ? "lock.devicePin" : "lock.unlockWithPasskey")}
          title={t(hasDevicePin(account.credential) ? "lock.devicePin" : "lock.unlockWithPasskey")}><AppIcon icon={LockKeyhole} size={14} /></span>}
      </Button>;
    })}
  </div>;
}

export function AccountChooser({ accounts, currentId, busy, error, onChoose, onLogin, onBack }: AccountListProps & {
  error: "switchFailed" | "reauth" | null;
  onLogin(): void;
  onBack?: () => void;
}) {
  const { t } = useI18n();
  return <main className="auth-shell auth-entry">
    {onBack && <AuthBackButton disabled={busy} onClick={onBack} />}
    <section className="auth-card account-picker" aria-labelledby="account-picker-title" aria-busy={busy}>
      <img className="brand-mark" src="/icon.svg" alt="Mint Notes" />
      <h1 id="account-picker-title">{t("account.switch")}</h1>
      <AccountList accounts={accounts} currentId={currentId} busy={busy} onChoose={onChoose} />
      {error && <Alert className="error" variant="destructive">{t(error === "reauth" ? "account.reauth" : "account.switchFailed")}</Alert>}
      <div className="auth-account-actions">
        <Button type="button" variant="ghost" disabled={busy} onClick={onLogin}><AppIcon icon={UserRoundPlus} data-icon="inline-start" />{t("account.otherLogin")}</Button>
      </div>
    </section>
  </main>;
}
