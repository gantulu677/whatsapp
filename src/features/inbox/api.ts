import { getSupabaseConfig, supabaseClient } from "../../lib/supabase/client";
import type {
  InboxAccount,
  InboxContact,
  InboxConversation,
  InboxDetailResponse,
  InboxListResponse,
  InboxMessage,
  InboxPagination,
  SendMessagePayload,
  SendMessageResponse,
} from "./types";

export class InboxApiError extends Error {
  readonly retryable: boolean;
  readonly code?: string;

  constructor(message: string, retryable = false, code?: string) {
    super(message);
    this.name = "InboxApiError";
    this.retryable = retryable;
    this.code = code;
  }
}

const EMPTY_PAGINATION: InboxPagination = { next_cursor: null, has_more: false };
type Cursor = { timestamp: string; id: string };

function encodeCursor(cursor: Cursor) {
  return btoa(JSON.stringify(cursor)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function decodeCursor(value?: string | null): Cursor | null {
  if (!value) return null;
  try {
    const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
    const parsed = JSON.parse(atob(normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "="))) as Partial<Cursor>;
    return typeof parsed.timestamp === "string" && typeof parsed.id === "string"
      ? { timestamp: parsed.timestamp, id: parsed.id }
      : null;
  } catch {
    return null;
  }
}

function cursorFilter(column: string, cursor: Cursor) {
  return `${column}.lt.${cursor.timestamp},and(${column}.eq.${cursor.timestamp},id.lt.${cursor.id})`;
}

async function getActiveAccount(): Promise<InboxAccount> {
  const { data, error } = await supabaseClient
    .from("whatsapp_settings")
    .select("id,name,phone_number_id")
    .eq("is_active", true)
    .limit(2);

  if (error) throw new InboxApiError(error.message, true, error.code);
  if (!data?.length) throw new InboxApiError("Tidak ada akun WhatsApp aktif.", false, "ACTIVE_ACCOUNT_NOT_FOUND");
  if (data.length !== 1) throw new InboxApiError("Konfigurasi harus memiliki tepat satu akun WhatsApp aktif.", false, "ACTIVE_ACCOUNT_AMBIGUOUS");

  return data[0] as InboxAccount;
}

type ContactRow = InboxContact & {
  phone_number_id: string;
  last_seen_at: string;
};

type MessageRow = {
  id: string;
  message_id: string | null;
  contact_id: string;
  direction: InboxMessage["direction"];
  status: string;
  status_updated_at: string | null;
  message_timestamp: string;
  message_type: string;
  message_content: string | null;
  context_message_id: string | null;
  error_code: string | null;
  error_message: string | null;
  raw_message: Record<string, unknown> | null;
  whatsapp_message_statuses?: Array<{
    id: string;
    status: string;
    status_timestamp: string;
    recipient_wa_id: string | null;
    error_code: string | null;
    error_title: string | null;
    error_message: string | null;
  }>;
  whatsapp_message_media?: Array<{
    id: string;
    media_id: string | null;
    mime_type: string | null;
    filename: string | null;
    sha256: string | null;
    size_bytes: number | null;
    caption: string | null;
  }>;
};

function mapMessage(row: MessageRow): InboxMessage {
  const raw = row.raw_message ?? {};
  const rawInteractive = raw.interactive && typeof raw.interactive === "object"
    ? raw.interactive as Record<string, unknown>
    : null;
  const interactive = rawInteractive && typeof rawInteractive.type === "string"
    ? rawInteractive
    : null;
  const statuses = [...(row.whatsapp_message_statuses ?? [])]
    .sort((a, b) => new Date(a.status_timestamp).getTime() - new Date(b.status_timestamp).getTime());
  const mediaBase = new URL("/functions/v1/whatsapp-media", getSupabaseConfig().url);
  const media = (row.whatsapp_message_media ?? []).map((item) => ({
    id: item.id,
    media_id: item.media_id,
    mime_type: item.mime_type,
    file_name: item.filename,
    sha256: item.sha256,
    file_size: item.size_bytes,
    caption: item.caption,
    ...(item.media_id ? { url: `${mediaBase.toString()}?media_id=${encodeURIComponent(item.media_id)}` } : {}),
  }));

  return {
    id: row.id,
    message_id: row.message_id,
    direction: row.direction,
    message_type: row.message_type,
    message_content: row.message_content,
    timestamp: row.message_timestamp,
    status: row.status,
    interactive: interactive as InboxMessage["interactive"],
    status_updated_at: row.status_updated_at,
    context_message_id: row.context_message_id,
    error: row.error_code || row.error_message
      ? { code: row.error_code, message: row.error_message }
      : (() => {
          const failed = [...statuses].reverse().find((item) => item.error_message || item.error_title || item.error_code);
          return failed ? { code: failed.error_code, message: failed.error_message ?? failed.error_title } : null;
        })(),
    statuses: statuses.map((item) => ({
      status: item.status,
      status_timestamp: item.status_timestamp,
      recipient_wa_id: item.recipient_wa_id,
      error_code: item.error_code,
      error_title: item.error_title,
      error_message: item.error_message,
    })),
    media,
  };
}

const MESSAGE_SUMMARY_SELECT = "id,message_id,contact_id,direction,status,message_timestamp,message_type,message_content";
const MESSAGE_DETAIL_SELECT = `
  id,message_id,contact_id,direction,status,status_updated_at,message_timestamp,message_type,message_content,
  context_message_id,error_code,error_message,raw_message,
  whatsapp_message_statuses(id,status,status_timestamp,recipient_wa_id,error_code,error_title,error_message),
  whatsapp_message_media(id,media_id,mime_type,filename,sha256,size_bytes,caption)
`;

async function getLatestMessages(accountId: string, contactIds: string[]) {
  if (!contactIds.length) return new Map<string, MessageRow>();
  const { data, error } = await supabaseClient
    .from("whatsapp_messages")
    .select(MESSAGE_SUMMARY_SELECT)
    .eq("account_id", accountId)
    .in("contact_id", contactIds)
    .order("message_timestamp", { ascending: false })
    .order("id", { ascending: false })
    .limit(Math.min(1000, contactIds.length * 20));

  if (error) throw new InboxApiError(error.message, true, error.code);
  const latest = new Map<string, MessageRow>();
  for (const row of (data ?? []) as unknown as MessageRow[]) {
    if (!latest.has(row.contact_id)) latest.set(row.contact_id, row);
  }
  return latest;
}

function mapConversations(contacts: ContactRow[], latest: Map<string, MessageRow>): InboxConversation[] {
  return contacts.flatMap((contact) => {
    const message = latest.get(contact.id);
    if (!message) return [];
    return [{
      contact: { id: contact.id, wa_id: contact.wa_id, profile_name: contact.profile_name },
      last_message: {
        id: message.id,
        message_id: message.message_id,
        direction: message.direction,
        message_type: message.message_type,
        message_content: message.message_content,
        timestamp: message.message_timestamp,
        status: message.status,
      },
    }];
  }).sort((a, b) => {
    const byTime = new Date(b.last_message.timestamp).getTime() - new Date(a.last_message.timestamp).getTime();
    return byTime || b.last_message.id.localeCompare(a.last_message.id);
  });
}

export async function getInboxList(limit = 50, cursor?: string | null): Promise<InboxListResponse> {
  const account = await getActiveAccount();
  const decoded = decodeCursor(cursor);
  let query = supabaseClient
    .from("whatsapp_contacts")
    .select("id,wa_id,profile_name,phone_number_id,last_seen_at")
    .eq("account_id", account.id)
    .order("last_seen_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(limit + 1);
  if (decoded) query = query.or(cursorFilter("last_seen_at", decoded));

  const { data, error } = await query;
  if (error) throw new InboxApiError(error.message, true, error.code);
  const rows = (data ?? []) as ContactRow[];
  const hasMore = rows.length > limit;
  const page = rows.slice(0, limit);
  const latest = await getLatestMessages(account.id, page.map((item) => item.id));
  const conversations = mapConversations(page, latest);
  const last = page.at(-1);

  return {
    success: true,
    mode: "list",
    account,
    conversations,
    pagination: {
      has_more: hasMore,
      next_cursor: hasMore && last ? encodeCursor({ timestamp: last.last_seen_at, id: last.id }) : null,
    },
  };
}

export async function searchInboxConversations(search: string, limit = 100): Promise<InboxConversation[]> {
  const term = search.trim();
  if (!term) return [];
  const account = await getActiveAccount();
  const safe = term.replace(/[,%()]/g, " ").trim();
  const contactQuery = supabaseClient
    .from("whatsapp_contacts")
    .select("id,wa_id,profile_name,phone_number_id,last_seen_at")
    .eq("account_id", account.id)
    .or(`wa_id.ilike.%${safe}%,profile_name.ilike.%${safe}%`)
    .limit(limit);
  const messageQuery = supabaseClient
    .from("whatsapp_messages")
    .select("contact_id")
    .eq("account_id", account.id)
    .ilike("message_content", `%${safe}%`)
    .limit(500);

  const [{ data: contacts, error: contactError }, { data: matchingMessages, error: messageError }] = await Promise.all([contactQuery, messageQuery]);
  if (contactError) throw new InboxApiError(contactError.message, true, contactError.code);
  if (messageError) throw new InboxApiError(messageError.message, true, messageError.code);

  const ids = [...new Set([
    ...((contacts ?? []).map((item) => item.id)),
    ...((matchingMessages ?? []).map((item) => item.contact_id)),
  ])].slice(0, limit);
  if (!ids.length) return [];

  const { data: matchedContacts, error: matchedError } = await supabaseClient
    .from("whatsapp_contacts")
    .select("id,wa_id,profile_name,phone_number_id,last_seen_at")
    .eq("account_id", account.id)
    .in("id", ids);
  if (matchedError) throw new InboxApiError(matchedError.message, true, matchedError.code);
  const latest = await getLatestMessages(account.id, ids);
  return mapConversations((matchedContacts ?? []) as ContactRow[], latest);
}

export async function getInboxDetail(contactId: string, limit = 50, cursor?: string | null): Promise<InboxDetailResponse> {
  const account = await getActiveAccount();
  const { data: contact, error: contactError } = await supabaseClient
    .from("whatsapp_contacts")
    .select("id,wa_id,profile_name")
    .eq("id", contactId)
    .eq("account_id", account.id)
    .maybeSingle();

  if (contactError) throw new InboxApiError(contactError.message, true, contactError.code);
  if (!contact) throw new InboxApiError("Kontak tidak ditemukan pada akun aktif.", false, "CONTACT_NOT_FOUND");

  const decoded = decodeCursor(cursor);
  let query = supabaseClient
    .from("whatsapp_messages")
    .select(MESSAGE_DETAIL_SELECT)
    .eq("account_id", account.id)
    .eq("contact_id", contactId)
    .order("message_timestamp", { ascending: false })
    .order("id", { ascending: false })
    .limit(limit + 1);
  if (decoded) query = query.or(cursorFilter("message_timestamp", decoded));

  const { data, error } = await query;
  if (error) throw new InboxApiError(error.message, true, error.code);
  const rows = (data ?? []) as unknown as MessageRow[];
  const hasMore = rows.length > limit;
  const page = rows.slice(0, limit);
  const oldest = page.at(-1);

  return {
    success: true,
    mode: "detail",
    account,
    contact: contact as InboxContact,
    messages: page.map(mapMessage).reverse(),
    pagination: {
      has_more: hasMore,
      next_cursor: hasMore && oldest
        ? encodeCursor({ timestamp: oldest.message_timestamp, id: oldest.id })
        : null,
    },
  };
}

async function functionRequest<T>(functionName: string, payload: unknown): Promise<T> {
  const { url, anonKey } = getSupabaseConfig();
  const endpoint = new URL(`/functions/v1/${functionName}`, url);
  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: "POST",
      headers: {
        apikey: anonKey,
        Authorization: `Bearer ${anonKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    });
  } catch {
    throw new InboxApiError("Koneksi ke server gagal. Periksa jaringan lalu coba lagi.", true, "NETWORK_ERROR");
  }

  const result = await response.json().catch(() => null) as Record<string, unknown> | null;
  if (!response.ok) {
    const nested = result?.error;
    const message = typeof nested === "string"
      ? nested
      : nested && typeof nested === "object" && "message" in nested
        ? String((nested as { message: unknown }).message)
        : typeof result?.message === "string" ? result.message : `Permintaan gagal (HTTP ${response.status}).`;
    const code = nested && typeof nested === "object" && "code" in nested
      ? String((nested as { code: unknown }).code)
      : undefined;
    if (result?.delivery_unknown === true) return result as T;
    throw new InboxApiError(message, false, code);
  }
  return result as T;
}

export async function sendWhatsappMessage(payload: SendMessagePayload) {
  const result = await functionRequest<SendMessageResponse>("whatsapp-send-message", payload);
  if (result.delivery_unknown) {
    throw new InboxApiError(
      result.error ?? result.persistence_warning ?? "Status pengiriman belum dapat dipastikan. Gunakan retry dengan ID permintaan yang sama.",
      true,
      "DELIVERY_UNKNOWN",
    );
  }
  if (!result.success) {
    const savedStatus = result.saved_message?.status;
    if (result.idempotent_replay && savedStatus === "pending") {
      throw new InboxApiError("Permintaan sebelumnya masih diproses. Tidak ada pesan baru yang dikirim; tunggu pembaruan status melalui Inbox.", false, "IDEMPOTENT_PENDING");
    }
    if (result.idempotent_replay && savedStatus === "failed") {
      throw new InboxApiError("Permintaan sebelumnya berstatus gagal. Permintaan yang sama tidak akan dikirim ulang otomatis.", false, "IDEMPOTENT_FAILED");
    }
    throw new InboxApiError(result.error ?? "WhatsApp tidak menerima pesan ini.", false, "SEND_REJECTED");
  }
  return result;
}
