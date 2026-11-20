import { useState } from "react";
import { ApiError } from "../lib/api";
import { isValidEmail, isValidPhone, normalizePhone } from "../lib/validators";
import { CUSTOMER_MESSAGE_MAX } from "@solidchat/shared/limits";

export interface PreChatValues {
  name: string;
  email: string;
  phone: string;
  message: string;
  consentGiven: boolean;
}

const MESSAGE_MAX_LENGTH = CUSTOMER_MESSAGE_MAX;
/** From this length the counter turns yellow as a heads-up; it turns red at the cap. */
const COUNTER_WARNING_LENGTH = 400;

export function PreChatForm({
  onSubmit,
  widgetColor,
  disabled = false,
}: {
  onSubmit: (values: PreChatValues) => Promise<void>;
  widgetColor: string;
  disabled?: boolean;
}) {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [message, setMessage] = useState("");
  const [consent, setConsent] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const trimmedName = name.trim();
  const trimmedEmail = email.trim();
  const trimmedPhone = phone.trim();
  const trimmedMessage = message.trim();
  const emailValid = isValidEmail(trimmedEmail);
  const phoneValid = isValidPhone(trimmedPhone);
  // Text over the cap is kept (not cut off) but cannot be sent until the visitor shortens it.
  const tooLong = message.length > MESSAGE_MAX_LENGTH;
  const canSubmit =
    trimmedName.length > 0 &&
    trimmedEmail.length > 0 &&
    trimmedPhone.length > 0 &&
    trimmedMessage.length > 0 &&
    emailValid &&
    phoneValid &&
    !tooLong &&
    consent &&
    !disabled &&
    !submitting;

  async function handleSubmit() {
    if (!canSubmit) return;

    setSubmitting(true);
    setError(null);
    try {
      await onSubmit({
        name: trimmedName,
        email: trimmedEmail,
        phone: normalizePhone(trimmedPhone),
        message: trimmedMessage,
        consentGiven: consent,
      });
    } catch (submitError) {
      if (submitError instanceof ApiError) {
        setError(submitError.message);
      } else if (submitError instanceof Error) {
        setError(submitError.message);
      } else {
        setError("Data belum bisa dikirim. Coba lagi.");
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="flex min-h-full flex-col justify-center gap-3 bg-ink px-5 py-5">
      <p className="mb-1 text-center text-sm text-zinc-300">
        Sebelum memulai, boleh kami minta data singkat berikut?
      </p>
      <input
        value={name}
        onChange={(e) => setName(e.target.value)}
        placeholder="Nama"
        disabled={submitting || disabled}
        className="rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm text-white placeholder:text-zinc-500"
      />
      <input
        value={email}
        onChange={(e) => setEmail(e.target.value)}
        placeholder="Email"
        disabled={submitting || disabled}
        className="rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm text-white placeholder:text-zinc-500"
      />
      {trimmedEmail.length > 0 && !emailValid ? (
        <p className="-mt-1 text-[11px] text-rose-400">
          Masukkan alamat email yang valid.
        </p>
      ) : null}
      <input
        value={phone}
        onChange={(e) => setPhone(e.target.value)}
        placeholder="No. Telepon / WhatsApp"
        disabled={submitting || disabled}
        className="rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm text-white placeholder:text-zinc-500"
      />
      {trimmedPhone.length > 0 && !phoneValid ? (
        <p className="-mt-1 text-[11px] text-rose-400">
          Masukkan nomor telepon yang valid.
        </p>
      ) : null}
      <textarea
        value={message}
        onChange={(e) => setMessage(e.target.value)}
        placeholder="Tulis pesan pertama"
        rows={3}
        disabled={submitting || disabled}
        className="resize-none rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm text-white placeholder:text-zinc-500"
      />

      <div className="flex items-center justify-between text-[10px]">
        {tooLong ? (
          <p role="alert" className="text-[11px] text-rose-400">
            Maksimal {MESSAGE_MAX_LENGTH} karakter.
          </p>
        ) : null}

        <p
          className={`ml-auto ${tooLong ? "text-red-400" : message.length >= COUNTER_WARNING_LENGTH ? "text-yellow-400" : "text-zinc-400"}`}
        >
          {message.length}/{MESSAGE_MAX_LENGTH}
        </p>
      </div>

      <label className="flex items-start gap-2 text-[11px] text-zinc-500">
        <input
          type="checkbox"
          checked={consent}
          onChange={(e) => setConsent(e.target.checked)}
          className="mt-0.5"
          disabled={submitting || disabled}
        />
        Saya menyetujui data ini digunakan sesuai kebijakan privasi Solid Gold
        Berjangka.
      </label>
      {error ? (
        <p className="text-center text-[11px] text-rose-400">{error}</p>
      ) : null}
      <button
        disabled={!canSubmit}
        onClick={() => {
          handleSubmit().catch(() => undefined);
        }}
        className="rounded-lg py-2 text-sm font-medium text-ink disabled:opacity-40"
        style={{ backgroundColor: widgetColor }}
      >
        {submitting ? "Mengirim..." : "Mulai Chat"}
      </button>
    </div>
  );
}
