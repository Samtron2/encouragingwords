import { useState, useEffect, useCallback, useRef } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { useAdmin } from "@/hooks/useAdmin";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Heart, Search, MoreVertical, Pencil, Trash2, UserPlus, Upload, X, BookUser, Merge } from "lucide-react";
import { toast } from "sonner";
import {
  isContactPickerSupported,
  pickContact,
  pickContacts,
  pickerErrorReason,
  findExistingRecipient,
  firstUsable,
} from "@/lib/contactPicker";
import ContactDetailsChooser from "@/components/ContactDetailsChooser";
import MergeContactsDialog from "@/components/MergeContactsDialog";
import type { Tab } from "@/components/BottomNav";
import type { PrefilledRecipient } from "@/components/MessageComposer";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { isLikelyValidEmail } from "@/lib/utils";

const GOOGLE_CLIENT_ID = "878390311268-gr1hjedful6oi20tntbvp1euv3fuku2n.apps.googleusercontent.com";

interface Recipient {
  id: string;
  name: string | null;
  email: string | null;
  phone: string | null;
  last_contacted_at: string | null;
  created_at: string | null;
}

const AVATAR_COLORS = [
  "hsl(var(--primary))",
  "hsl(var(--accent))",
  "hsl(220 70% 55%)",
  "hsl(340 65% 50%)",
  "hsl(160 50% 40%)",
  "hsl(30 80% 50%)",
  "hsl(270 55% 50%)",
  "hsl(190 60% 45%)",
];

function getAvatarColor(name: string | null): string {
  if (!name) return AVATAR_COLORS[0];
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = name.charCodeAt(i) + ((hash << 5) - hash);
  }
  return AVATAR_COLORS[Math.abs(hash) % AVATAR_COLORS.length];
}

function getInitial(name: string | null): string {
  if (!name) return "?";
  return name.trim().charAt(0).toUpperCase();
}

function daysAgoLabel(dateStr: string | null): string {
  if (!dateStr) return "Not yet encouraged";
  const days = Math.round(
    (Date.now() - new Date(dateStr).getTime()) / (1000 * 60 * 60 * 24)
  );
  if (days === 0) return "Encouraged today";
  if (days === 1) return "Encouraged yesterday";
  return `Encouraged ${days} days ago`;
}

type SaveStatus = "added" | "updated" | "failed";
type ExistingRow = { id: string; email: string | null; phone: string | null };

interface PeopleScreenProps {
  onSelectContact: (prefill: PrefilledRecipient) => void;
}

export default function PeopleScreen({ onSelectContact }: PeopleScreenProps) {
  const { user } = useAuth();
  const { isAdmin } = useAdmin();
  const [contacts, setContacts] = useState<Recipient[]>([]);
  const [search, setSearch] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editForm, setEditForm] = useState({ name: "", email: "", phone: "" });
  const [loading, setLoading] = useState(true);
  const [showAddForm, setShowAddForm] = useState(false);
  const [addForm, setAddForm] = useState({ name: "", email: "", phone: "" });
  const [addingContact, setAddingContact] = useState(false);
  const [contactPickerSupported] = useState(() => isContactPickerSupported());

  const [pickerChoice, setPickerChoice] = useState<{ name?: string; emails: string[]; phones: string[] } | null>(null);

  const [highlightId, setHighlightId] = useState<string | null>(null);

  const applyPickedToAddForm = (name: string | undefined, email: string, phone: string) => {
    setAddForm({
      name: name || "",
      email,
      phone,
    });
  };

  const pickerErrorMessage = (err: unknown) =>
    `We couldn't open your contacts (${pickerErrorReason(err)}). You can type someone in with Add.`;

  const handleAddPickContact = async () => {
    try {
      const picked = await pickContact();
      if (!picked) return;
      const needsChooser = picked.emails.length > 1 || picked.phones.length > 1;
      if (!needsChooser) {
        await finishPick(picked.name, picked.emails[0] || "", picked.phones[0] || "");
        return;
      }
      setPickerChoice({ name: picked.name, emails: picked.emails, phones: picked.phones });
    } catch (err) {
      toast.error(pickerErrorMessage(err));
    }
  };
  const [importingGoogle, setImportingGoogle] = useState(false);
  const [importingPhone, setImportingPhone] = useState(false);
  const [googleContacts, setGoogleContacts] = useState<Array<{ name: string; email: string; phone: string; selected: boolean }>>([]);
  const [showGooglePreview, setShowGooglePreview] = useState(false);

  // Select / merge mode
  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [mergeOpen, setMergeOpen] = useState(false);
  const [merging, setMerging] = useState(false);

  const exitSelectMode = () => {
    setSelectMode(false);
    setSelectedIds([]);
    setMergeOpen(false);
  };

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const selectedContacts = contacts.filter((c) => selectedIds.includes(c.id));

  const handleMerge = async (choice: { name: string | null; email: string | null; phone: string | null }) => {
    if (selectedContacts.length !== 2 || !user) return;
    const [x, y] = selectedContacts;
    const xTime = x.created_at ? new Date(x.created_at).getTime() : Infinity;
    const yTime = y.created_at ? new Date(y.created_at).getTime() : Infinity;
    const keeper = xTime <= yTime ? x : y;
    const loser = keeper === x ? y : x;

    setMerging(true);
    try {
      const lastContacted = (() => {
        const kt = keeper.last_contacted_at ? new Date(keeper.last_contacted_at).getTime() : 0;
        const lt = loser.last_contacted_at ? new Date(loser.last_contacted_at).getTime() : 0;
        const max = Math.max(kt, lt);
        return max > 0 ? new Date(max).toISOString() : null;
      })();

      const { error: updErr } = await supabase
        .from("recipients")
        .update({
          name: choice.name,
          email: choice.email,
          phone: choice.phone,
          last_contacted_at: lastContacted,
        })
        .eq("id", keeper.id);
      if (updErr) throw updErr;

      const { error: msgErr } = await supabase
        .from("messages")
        .update({ recipient_id: keeper.id })
        .eq("recipient_id", loser.id);
      if (msgErr) throw msgErr;

      const { error: delErr } = await supabase
        .from("recipients")
        .delete()
        .eq("id", loser.id);
      if (delErr) throw delErr;

      toast.success(`Merged into ${choice.name ?? "contact"}.`);
      exitSelectMode();
      await fetchContacts();
    } catch (err: any) {
      console.error("Merge failed:", err);
      toast.error("Couldn't merge these contacts. Nothing was deleted.");
    } finally {
      setMerging(false);
    }
  };


  const fetchContacts = useCallback(async () => {
    if (!user) return;
    const { data } = await supabase
      .from("recipients")
      .select("id, name, email, phone, last_contacted_at, created_at")
      .eq("user_id", user.id)
      .order("last_contacted_at", { ascending: false, nullsFirst: false });
    setContacts(data ?? []);
    setLoading(false);
  }, [user]);

  useEffect(() => {
    fetchContacts();
  }, [fetchContacts]);

  // Bring a just-saved person into view, then let the highlight fade.
  useEffect(() => {
    if (!highlightId) return;
    document.getElementById(`person-${highlightId}`)?.scrollIntoView({ block: "center", behavior: "smooth" });
    const t = setTimeout(() => setHighlightId(null), 3000);
    return () => clearTimeout(t);
  }, [highlightId, contacts]);

  const filtered = contacts.filter((c) => {
    if (!search) return true;
    const q = search.toLowerCase();
    return (
      c.name?.toLowerCase().includes(q) ||
      c.email?.toLowerCase().includes(q) ||
      c.phone?.includes(q)
    );
  });

  const handleTap = (c: Recipient) => {
    const prefill: PrefilledRecipient = {};
    if (c.name) prefill.name = c.name;
    if (c.email) prefill.email = c.email;
    if (c.phone) prefill.phone = c.phone;
    onSelectContact(prefill);
  };

  const startEdit = (c: Recipient) => {
    setEditingId(c.id);
    setEditForm({
      name: c.name ?? "",
      email: c.email ?? "",
      phone: c.phone ?? "",
    });
  };

  const saveEdit = async () => {
    if (!editingId) return;
    if (editForm.email.trim() && !isLikelyValidEmail(editForm.email)) {
      toast.error("That email looks incomplete — double-check it (missing .com or .net?)");
      return;
    }
    const { error } = await supabase
      .from("recipients")
      .update({
        name: editForm.name || null,
        email: editForm.email || null,
        phone: editForm.phone || null,
      })
      .eq("id", editingId);
    if (error) {
      toast.error("Failed to update contact");
    } else {
      toast.success("Contact updated");
      setEditingId(null);
      fetchContacts();
    }
  };

  const handleDelete = async (id: string, name: string | null) => {
    const { error } = await supabase.from("recipients").delete().eq("id", id);
    if (error) {
      toast.error("Failed to delete contact");
    } else {
      toast.success(`${name ?? "Contact"} removed`);
      setContacts((prev) => prev.filter((c) => c.id !== id));
    }
  };

  // Every contact a person can already reach, for duplicate matching by
  // email (any case) or phone (digits only). Returns null when it can't load.
  const loadExistingRows = async (): Promise<ExistingRow[] | null> => {
    if (!user) return null;
    const { data, error } = await supabase
      .from("recipients")
      .select("id, email, phone")
      .eq("user_id", user.id);
    if (error) {
      console.error("Couldn't load contacts for matching:", error);
      return null;
    }
    return (data ?? []) as ExistingRow[];
  };

  // Saves one person, updating a matching saved person instead of adding a
  // second copy. On update, empty fields never erase saved details.
  // Keeps `rows` current so later saves in the same batch match too.
  const saveRecipient = async (
    c: { name?: string | null; email?: string | null; phone?: string | null },
    rows: ExistingRow[],
  ): Promise<{ status: SaveStatus; id?: string }> => {
    if (!user) return { status: "failed" };
    const name = c.name?.trim() || null;
    const email = c.email?.trim() || null;
    const phone = c.phone?.trim() || null;
    const existing = findExistingRecipient(rows, { email, phone });
    if (existing) {
      const { error } = await supabase
        .from("recipients")
        .update({
          name: name ?? undefined,
          email: email ?? undefined,
          phone: phone ?? undefined,
        })
        .eq("id", existing.id);
      if (error) {
        console.error("Contact update failed:", error);
        return { status: "failed" };
      }
      if (email) existing.email = email;
      if (phone) existing.phone = phone;
      return { status: "updated", id: existing.id };
    }
    const { data, error } = await supabase
      .from("recipients")
      .insert({ user_id: user.id, name: name, email: email, phone: phone })
      .select("id")
      .single();
    if (error || !data) {
      console.error("Contact insert failed:", error);
      return { status: "failed" };
    }
    rows.push({ id: data.id, email: email, phone: phone });
    return { status: "added", id: data.id };
  };

  // Saves the Add form's person (typed or picked) and reports the truth.
  const saveOneContact = async (name: string, email: string, phone: string): Promise<boolean> => {
    setAddingContact(true);
    try {
      const rows = await loadExistingRows();
      const result = rows ? await saveRecipient({ name, email, phone }, rows) : { status: "failed" as SaveStatus };
      if (result.status === "failed") {
        toast.error(`We couldn't save ${name}. Nothing was saved. Check your connection and tap Save contact again.`);
        return false;
      }
      toast.success(`${name} saved to People`);
      setAddForm({ name: "", email: "", phone: "" });
      setShowAddForm(false);
      setSearch("");
      await fetchContacts();
      if (result.id) setHighlightId(result.id);
      return true;
    } catch (err) {
      console.error("Contact save failed:", err);
      toast.error(`We couldn't save ${name}. Nothing was saved. Check your connection and tap Save contact again.`);
      return false;
    } finally {
      setAddingContact(false);
    }
  };

  // After a phone pick (and after "Use these"), save in one step when the
  // details are complete; otherwise fill the form and say what's missing.
  const finishPick = async (rawName: string | undefined, rawEmail: string, rawPhone: string) => {
    const name = rawName?.trim() || "";
    const email = rawEmail.trim();
    const phone = rawPhone.trim();
    applyPickedToAddForm(name, email, phone);
    if (!email && !phone) {
      toast.error(
        `Your phone didn't share a phone number or email for ${name || "that contact"}. Type one in, then tap Save contact.`,
      );
      return;
    }
    if (email && !isLikelyValidEmail(email)) {
      toast.error("That email looks incomplete. Fix it, then tap Save contact.");
      return;
    }
    if (!name) {
      toast.error("Add a name, then tap Save contact.");
      return;
    }
    await saveOneContact(name, email, phone);
  };

  const handleAddContact = async () => {
    if (!user) return;
    const name = addForm.name.trim();
    const email = addForm.email.trim();
    const phone = addForm.phone.trim();
    if (!name) { toast.error("Name is required."); return; }
    if (!email && !phone) { toast.error("Please add an email or phone number."); return; }
    if (email && !isLikelyValidEmail(email)) {
      toast.error("That email looks incomplete — double-check it (missing .com or .net?)");
      return;
    }
    await saveOneContact(name, email, phone);
  };

  const importContacts = async (
    list: Array<{ name: string | null | undefined; email: string | null | undefined; phone: string | null | undefined }>
  ) => {
    let added = 0;
    let updated = 0;
    let failed = 0;
    let skipped = 0;
    const rows = await loadExistingRows();
    for (const c of list) {
      if (!c.email && !c.phone) {
        skipped++;
        continue;
      }
      if (!rows) {
        failed++;
        continue;
      }
      try {
        const result = await saveRecipient(c, rows);
        if (result.status === "added") added++;
        else if (result.status === "updated") updated++;
        else failed++;
      } catch (err) {
        console.error("Import failed for contact:", err);
        failed++;
      }
    }
    return { added, updated, failed, skipped };
  };

  const reportImportResult = (added: number, updated: number, failed: number, skipped: number) => {
    const saved = added + updated;
    if (saved > 0 && failed === 0) {
      toast.success(
        `${added} added, ${updated} updated.` +
        (skipped > 0 ? ` ${skipped} skipped because they have no phone or email.` : "")
      );
    } else if (saved > 0 && failed > 0) {
      toast.warning(`${added} added, ${updated} updated. ${failed} couldn't be saved. Try those again or add them with the Add button.`);
    } else if (failed > 0) {
      toast.error("We couldn't save those contacts. Try again, or add them with the Add button.");
    } else {
      toast.error("Those contacts don't have a phone number or email, so there was nothing to add.");
    }
  };

  const handlePhonePicker = async () => {
    let picked: Awaited<ReturnType<typeof pickContacts>>;
    try {
      picked = await pickContacts();
    } catch (err) {
      toast.error(pickerErrorMessage(err));
      return;
    }
    if (!picked || picked.length === 0) return;
    setImportingPhone(true);
    try {
      const list = picked.map((c) => {
        const usable = firstUsable(c);
        return { name: c.name, email: usable.email || undefined, phone: usable.phone || undefined };
      });
      const { added, updated, failed, skipped } = await importContacts(list);
      reportImportResult(added, updated, failed, skipped);
      fetchContacts();
    } finally {
      setImportingPhone(false);
    }
  };

  const handleGoogleImport = () => {
    if (!(window as any).google) {
      toast.error("Google sign-in not available. Please refresh and try again.");
      return;
    }
    const client = (window as any).google.accounts.oauth2.initTokenClient({
      client_id: GOOGLE_CLIENT_ID,
      scope: "https://www.googleapis.com/auth/contacts.readonly",
      callback: async (response: any) => {
        if (response.error) {
          toast.error("Google didn't allow access to your contacts.");
          return;
        }
        setImportingGoogle(true);
        try {
          const res = await fetch(
            "https://people.googleapis.com/v1/people/me/connections?personFields=names,emailAddresses,phoneNumbers&pageSize=500",
            { headers: { Authorization: `Bearer ${response.access_token}` } }
          );
          if (!res.ok) {
            toast.error("Google didn't allow access to your contacts.");
            setImportingGoogle(false);
            return;
          }
          const data = await res.json();
          const connections = data.connections || [];
          const parsed = connections
            .map((p: any) => ({
              name: p.names?.[0]?.displayName?.trim() || "",
              email: p.emailAddresses?.[0]?.value?.trim() || "",
              phone: p.phoneNumbers?.[0]?.value?.trim() || "",
              selected: true,
            }))
            .filter((c: any) => c.name && (c.email || c.phone));
          if (parsed.length === 0) {
            toast.error("No contacts with email or phone found in your Google account.");
            setImportingGoogle(false);
            return;
          }
          setGoogleContacts(parsed);
          setShowGooglePreview(true);
        } catch (err) {
          toast.error("Failed to fetch Google contacts.");
        }
        setImportingGoogle(false);
      },
    });
    client.requestAccessToken();
  };

  const confirmGoogleImport = async () => {
    if (!user) return;
    const toImport = googleContacts.filter((c) => c.selected);
    if (toImport.length === 0) { toast.error("No contacts selected."); return; }
    setImportingGoogle(true);
    const { added, updated, failed, skipped } = await importContacts(
      toImport.map((c) => ({ name: c.name || null, email: c.email || null, phone: c.phone || null }))
    );
    reportImportResult(added, updated, failed, skipped);
    setShowGooglePreview(false);
    setGoogleContacts([]);
    setImportingGoogle(false);
    fetchContacts();
  };

  if (loading) {
    return (
      <div className="flex flex-1 items-center justify-center pt-20">
        <div className="h-8 w-8 rounded-full border-2 border-primary border-t-transparent animate-spin" />
      </div>
    );
  }

  return (
    <div className="flex flex-col pb-24">
      <header className="sticky top-0 z-20 bg-background/95 backdrop-blur px-5 pt-5 pb-3">
        <div className="flex items-center justify-between mb-3">
          <h1 className="font-display text-2xl font-bold text-primary">
            {selectMode
              ? `${selectedIds.length} selected`
              : "People"}
          </h1>
          <div className="flex gap-2">
            {selectMode ? (
              <button
                onClick={exitSelectMode}
                className="rounded-full border border-border px-3 py-1.5 text-sm font-medium text-muted-foreground hover:text-foreground transition-colors"
              >
                Cancel
              </button>
            ) : (
              <>
                {isAdmin && (
                  <button
                    onClick={handleGoogleImport}
                    disabled={importingGoogle}
                    className="flex items-center gap-1.5 rounded-full border border-border px-3 py-1.5 text-sm font-medium text-muted-foreground hover:text-foreground transition-colors disabled:opacity-50"
                  >
                    <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">
                      <path d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" fill="#4285F4"/>
                      <path d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" fill="#34A853"/>
                      <path d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l3.66-2.84z" fill="#FBBC05"/>
                      <path d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" fill="#EA4335"/>
                    </svg>
                    {importingGoogle ? "Importing…" : "Google"}
                  </button>
                )}
                {contactPickerSupported && (
                  <button
                    onClick={handlePhonePicker}
                    disabled={importingPhone}
                    className="flex items-center gap-1.5 rounded-full border border-border px-3 py-1.5 text-sm font-medium text-muted-foreground hover:text-foreground transition-colors disabled:opacity-50"
                  >
                    <Upload className="h-3.5 w-3.5" />
                    {importingPhone ? "Importing…" : "Import"}
                  </button>
                )}
                {contacts.length >= 2 && (
                  <button
                    onClick={() => { setSelectMode(true); setSelectedIds([]); }}
                    className="rounded-full border border-border px-3 py-1.5 text-sm font-medium text-muted-foreground hover:text-foreground transition-colors"
                  >
                    Select
                  </button>
                )}
                <button
                  onClick={() => setShowAddForm((v) => !v)}
                  className="flex items-center gap-1.5 rounded-full bg-primary text-primary-foreground px-3 py-1.5 text-sm font-medium hover:opacity-90 transition-opacity"
                >
                  <UserPlus className="h-3.5 w-3.5" />
                  Add
                </button>
              </>
            )}
          </div>
        </div>
        {selectMode && (
          <div className="mb-3">
            {selectedIds.length === 2 ? (
              <button
                onClick={() => setMergeOpen(true)}
                className="w-full flex items-center justify-center gap-2 rounded-full bg-accent px-4 py-2.5 text-sm font-bold text-accent-foreground shadow-glow hover:bg-accent/90 transition-colors"
              >
                <Merge className="h-4 w-4" />
                Merge
              </button>
            ) : (
              <p className="text-xs text-muted-foreground text-center">
                Select two people to merge.
              </p>
            )}
          </div>
        )}
        <div className="relative">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input
            placeholder="Search contacts…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="pl-9"
          />
        </div>
      </header>

      {showAddForm && (
        <div className="mx-4 mt-2 mb-3 rounded-2xl bg-card p-4 shadow-card space-y-3 animate-fade-in">
          <p className="text-base font-semibold text-foreground">New contact</p>
          {contactPickerSupported ? (
            <button
              type="button"
              onClick={handleAddPickContact}
              disabled={addingContact}
              className="disabled:opacity-50 inline-flex items-center gap-2 rounded-full border border-border bg-secondary/40 px-4 py-2 text-sm font-medium text-foreground hover:bg-secondary/70 transition-colors"
            >
              <BookUser className="h-4 w-4" />
              Choose from contacts
            </button>
          ) : (
            <p className="text-sm text-muted-foreground">
              Picking from your phone's contacts works in Chrome on Android. You can still type someone in here.
            </p>
          )}
          <Input
            placeholder="Name (required)"
            autoComplete="off"
            name="recipient-contact-name"
            value={addForm.name}
            onChange={(e) => setAddForm((f) => ({ ...f, name: e.target.value }))}
          />
          <Input
            placeholder="Email"
            type="email"
            autoComplete="off"
            name="recipient-contact-email"
            value={addForm.email}
            onChange={(e) => setAddForm((f) => ({ ...f, email: e.target.value }))}
          />
          <Input
            placeholder="Phone number"
            type="tel"
            autoComplete="off"
            name="recipient-contact-phone"
            value={addForm.phone}
            onChange={(e) => setAddForm((f) => ({ ...f, phone: e.target.value }))}
          />
          <div className="flex gap-2 pt-1">
            <Button
              size="sm"
              onClick={handleAddContact}
              disabled={addingContact}
              className="rounded-full bg-accent text-accent-foreground hover:bg-accent/90"
            >
              {addingContact ? "Saving…" : "Save contact"}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => { setShowAddForm(false); setAddForm({ name: "", email: "", phone: "" }); }}
            >
              Cancel
            </Button>
          </div>
        </div>
      )}

      {showGooglePreview && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 backdrop-blur-sm">
          <div className="w-full max-w-lg bg-card rounded-t-3xl p-5 shadow-elevated max-h-[80vh] flex flex-col">
            <div className="flex items-center justify-between mb-4">
              <h2 className="font-display text-xl font-bold text-foreground">
                Import from Google
              </h2>
              <button
                onClick={() => { setShowGooglePreview(false); setGoogleContacts([]); }}
                className="p-1.5 rounded-full hover:bg-muted transition-colors text-muted-foreground"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <p className="text-sm text-muted-foreground mb-3">
              {googleContacts.filter(c => c.selected).length} of {googleContacts.length} contacts selected. Tap to deselect.
            </p>
            <div className="overflow-y-auto flex-1 space-y-2 mb-4">
              {googleContacts.map((c, i) => (
                <button
                  key={i}
                  onClick={() => setGoogleContacts(prev => prev.map((x, j) => j === i ? { ...x, selected: !x.selected } : x))}
                  className={`w-full flex items-center gap-3 rounded-xl p-3 text-left transition-colors ${
                    c.selected ? "bg-primary/10 border border-primary/30" : "bg-muted/40 border border-transparent opacity-50"
                  }`}
                >
                  <div
                    className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-white font-bold text-sm"
                    style={{ backgroundColor: c.selected ? "hsl(var(--primary))" : "hsl(var(--muted-foreground))" }}
                  >
                    {c.name.charAt(0).toUpperCase()}
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-semibold truncate">{c.name}</p>
                    <p className="text-xs text-muted-foreground truncate">{c.email || c.phone}</p>
                  </div>
                  <div className={`h-4 w-4 rounded-full border-2 shrink-0 ${c.selected ? "bg-primary border-primary" : "border-muted-foreground"}`} />
                </button>
              ))}
            </div>
            <div className="flex gap-2">
              <Button
                onClick={confirmGoogleImport}
                disabled={importingGoogle || googleContacts.filter(c => c.selected).length === 0}
                className="flex-1 rounded-full bg-accent text-accent-foreground hover:bg-accent/90 font-bold"
              >
                {importingGoogle ? "Importing…" : `Import ${googleContacts.filter(c => c.selected).length} contacts`}
              </Button>
              <Button
                variant="ghost"
                onClick={() => { setShowGooglePreview(false); setGoogleContacts([]); }}
                className="rounded-full"
              >
                Cancel
              </Button>
            </div>
          </div>
        </div>
      )}

      {filtered.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center px-6 pt-32 text-center">
          <Heart className="h-12 w-12 text-muted-foreground/40 mb-4" />
          <p className="text-lg font-medium text-muted-foreground max-w-xs leading-snug">
            {search
              ? "No contacts match your search."
              : "No one here yet. Add the people you want to encourage and they'll be one tap away."}
          </p>
          {!search && (
            <Button
              onClick={() => setShowAddForm(true)}
              className="mt-6 rounded-full bg-accent text-accent-foreground hover:bg-accent/90 font-semibold px-6 h-12"
            >
              <UserPlus className="h-4 w-4 mr-2" />
              Add someone
            </Button>
          )}
        </div>
      ) : (

        <div className="px-4 space-y-2 mt-2">
          {filtered.map((c) => {
            const isSelected = selectedIds.includes(c.id);
            return (
            <div key={c.id} id={`person-${c.id}`}>
              <div
                className={`rounded-2xl bg-card p-4 shadow-card flex items-center gap-3 cursor-pointer transition-colors ${
                  selectMode && isSelected ? "ring-2 ring-accent bg-accent/5" : "hover:bg-muted/50"
                } ${highlightId === c.id ? "ring-2 ring-accent" : ""}`}
                onClick={() => {
                  if (selectMode) toggleSelect(c.id);
                  else if (editingId !== c.id) handleTap(c);
                }}
              >
                {selectMode && (
                  <div
                    className={`h-5 w-5 shrink-0 rounded-full border-2 flex items-center justify-center ${
                      isSelected ? "border-accent bg-accent" : "border-muted-foreground"
                    }`}
                  >
                    {isSelected && (
                      <svg className="h-3 w-3 text-accent-foreground" viewBox="0 0 20 20" fill="currentColor">
                        <path fillRule="evenodd" d="M16.7 5.3a1 1 0 010 1.4l-8 8a1 1 0 01-1.4 0l-4-4a1 1 0 111.4-1.4L8 12.6l7.3-7.3a1 1 0 011.4 0z" clipRule="evenodd" />
                      </svg>
                    )}
                  </div>
                )}
                <div
                  className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-white font-bold text-lg"
                  style={{ backgroundColor: getAvatarColor(c.name) }}
                >
                  {getInitial(c.name)}
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-base font-semibold leading-snug truncate">
                    {c.name || "Unnamed"}
                  </p>
                  <p className="text-sm text-muted-foreground truncate">
                    {c.email || c.phone || "No contact info"}
                  </p>
                  <p className="text-xs text-muted-foreground/70 mt-0.5">
                    {daysAgoLabel(c.last_contacted_at)}
                  </p>
                </div>
                {!selectMode && (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild onClick={(e) => e.stopPropagation()}>
                      <button className="p-1.5 rounded-full hover:bg-muted transition-colors">
                        <MoreVertical className="h-4 w-4 text-muted-foreground" />
                      </button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem onClick={(e) => { e.stopPropagation(); startEdit(c); }}>
                        <Pencil className="h-4 w-4 mr-2" /> Edit
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        className="text-destructive focus:text-destructive"
                        onClick={(e) => { e.stopPropagation(); handleDelete(c.id, c.name); }}
                      >
                        <Trash2 className="h-4 w-4 mr-2" /> Delete
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}
              </div>

              {editingId === c.id && (
                <div className="rounded-2xl bg-muted/50 p-4 mt-1 space-y-2 animate-fade-in">
                  <Input
                    placeholder="Name"
                    value={editForm.name}
                    onChange={(e) => setEditForm((f) => ({ ...f, name: e.target.value }))}
                  />
                  <Input
                    placeholder="Email"
                    value={editForm.email}
                    onChange={(e) => setEditForm((f) => ({ ...f, email: e.target.value }))}
                  />
                  <Input
                    placeholder="Phone"
                    value={editForm.phone}
                    onChange={(e) => setEditForm((f) => ({ ...f, phone: e.target.value }))}
                  />
                  <div className="flex gap-2 pt-1">
                    <Button size="sm" onClick={saveEdit}>Save</Button>
                    <Button size="sm" variant="ghost" onClick={() => setEditingId(null)}>Cancel</Button>
                  </div>
                </div>
              )}
            </div>
            );
          })}
        </div>
      )}

      <ContactDetailsChooser
        open={!!pickerChoice}
        name={pickerChoice?.name}
        emails={pickerChoice?.emails ?? []}
        phones={pickerChoice?.phones ?? []}
        onCancel={() => setPickerChoice(null)}
        onConfirm={(choice) => {
          const name = pickerChoice?.name;
          setPickerChoice(null);
          void finishPick(name, choice.email, choice.phone);
        }}
      />

      <MergeContactsDialog
        open={mergeOpen && selectedContacts.length === 2 && !merging}
        a={selectedContacts[0] ?? null}
        b={selectedContacts[1] ?? null}
        onCancel={() => setMergeOpen(false)}
        onConfirm={handleMerge}
      />
    </div>
  );
}
