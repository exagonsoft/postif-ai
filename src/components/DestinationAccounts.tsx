"use client";

import { useAppLanguage } from "@/i18n/provider";
import { platformName } from "@/lib/publication-view";
import { PlatformBadge } from "./PublicationResults";

export interface DestinationAccount { id: number; brandId: number; platform: string; accountName: string; handle: string }

/** Accounts a post will use: the only one of a network, or the ones chosen when the brand has several. */
export function destinationAccounts(accounts: DestinationAccount[], brandId: number, platforms: string[], chosen: number[]) {
  const rows = platforms.map(platform => {
    const options = accounts.filter(account => account.brandId === brandId && account.platform === platform);
    const selected = platform === "tiktok" ? [] : options.length === 1 ? options : options.filter(account => chosen.includes(account.id));
    return { platform, options, selected };
  });
  return {
    rows, ids: rows.flatMap(row => row.selected.map(account => account.id)),
    /** Networks with several accounts and none chosen: they cannot be sent anywhere yet. */
    undecided: rows.filter(row => row.platform !== "tiktok" && row.options.length > 1 && !row.selected.length).map(row => row.platform),
    disconnected: rows.filter(row => !row.options.length).map(row => row.platform),
  };
}

export function DestinationAccounts({ accounts, brandId, platforms, value, onChange, disabled = false }: {
  accounts: DestinationAccount[]; brandId: number; platforms: string[]; value: number[]; onChange: (ids: number[]) => void; disabled?: boolean;
}) {
  const { t } = useAppLanguage();
  const { rows } = destinationAccounts(accounts, brandId, platforms, value);
  return <fieldset disabled={disabled} data-destinations className="space-y-2">
    <legend className="mb-2 text-xs font-bold">{t("studioSubmit.destinations")}</legend>
    <ul className="grid gap-2 sm:grid-cols-2">
      {rows.map(({ platform, options, selected }) => <li key={platform} data-destination-platform={platform} className="elevated-card flex items-start gap-3 rounded-2xl p-3">
        <PlatformBadge platform={platform} />
        <div className="min-w-0 flex-1 text-xs">
          <p className="font-bold">{platformName(platform)}</p>
          {!options.length ? <p className="mt-0.5 text-amber-500">{t("studioSubmit.notConnected")}</p>
            : platform === "tiktok" ? <p className="mt-0.5 text-[var(--text-secondary)]">{t("studioSubmit.tiktokAccount")}</p>
            : options.length === 1 ? <p className="mt-0.5 break-words text-[var(--text-secondary)]">{options[0].accountName}</p>
            : <>
              {!selected.length && <p className="mt-0.5 text-amber-500">{t("studioSubmit.chooseAccounts")}</p>}
              {options.map(account => <label key={account.id} className="mt-1.5 flex cursor-pointer items-start gap-2"><input type="checkbox" data-account={account.id} checked={value.includes(account.id)} className="mt-0.5 accent-violet-600"
                onChange={event => onChange(event.target.checked ? [...value, account.id] : value.filter(id => id !== account.id))} /><span className="min-w-0 break-words">{account.accountName}</span></label>)}
            </>}
        </div>
      </li>)}
    </ul>
  </fieldset>;
}
