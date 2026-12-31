import { Select } from "@/components/ui/select";
import { Languages } from "lucide-react";
import { LANGUAGE_OPTIONS, type LanguagePreference, useI18n } from "../i18n";

export function LanguageSelect({
  value,
  onChange,
  className,
  id,
  "aria-describedby": describedBy
}: {
  value: LanguagePreference;
  onChange: (value: LanguagePreference) => void;
  className?: string;
  id?: string;
  "aria-describedby"?: string;
}) {
  const { t } = useI18n();
  return (
    <Select
      leadingIcon={Languages}
      className={className}
      id={id}
      aria-describedby={describedBy}
      value={value}
      items={LANGUAGE_OPTIONS.map((option) => option.value === "system" ? { ...option, label: t("language.system") } : option)}
      onValueChange={onChange}
      aria-label={t("language.selector")}
    />
  );
}
