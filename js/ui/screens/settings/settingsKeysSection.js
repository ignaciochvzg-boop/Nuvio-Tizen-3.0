import { I18n } from "../../../i18n/index.js";
import { clearUserKeys, getUserKeys, saveUserKey } from "../../../data/local/userKeysStore.js";
import { validateTmdbApiKey } from "../../../data/remote/tmdbKeyValidation.js";
import { maskValue } from "./settingsScreenHelpers-05-mask-value.js";

const t = (key, params = {}, fallback = key) => I18n.t(key, params, { fallback });

// Fase 12: Ajustes → Claves y servicios. Las claves se guardan en
// localStorage ("nuvio.userKeys.v1"); user-keys.js las aplica al arranque, así
// que guardar/cambiar requiere reiniciar la app. Los valores se muestran
// enmascarados y nunca se registran en logs.
const KEY_ROWS = [
  { name: "TMDB_API_KEY", title: "TMDB", subtitleKey: "settings_keys_tmdb_hint" },
  { name: "TRAKT_CLIENT_ID", title: "Trakt Client ID", subtitleKey: "settings_keys_trakt_id_hint" },
  {
    name: "TRAKT_CLIENT_SECRET",
    title: "Trakt Client Secret",
    subtitleKey: "settings_keys_trakt_secret_hint"
  },
  { name: "SIMKL_CLIENT_ID", title: "Simkl Client ID", subtitleKey: "settings_keys_simkl_hint" },
  {
    name: "PREMIUMIZE_CLIENT_ID",
    title: "Premiumize Client ID",
    subtitleKey: "settings_keys_premiumize_hint"
  },
  {
    name: "NUVIO_SUPABASE_URL",
    title: "Supabase URL",
    subtitleKey: "settings_keys_supabase_url_hint",
    inputType: "url"
  },
  {
    name: "NUVIO_SUPABASE_ANON_KEY",
    title: "Supabase anon key",
    subtitleKey: "settings_keys_supabase_anon_hint"
  }
];

export function renderKeysSection(sectionMeta) {
  const keys = getUserKeys();
  const notSet = t("settings_keys_not_set", {}, "Not set");

  const promptRestart = (returnFocusKey) => {
    this.openOptionDialog({
      title: t("settings_keys_restart_title", {}, "Restart required"),
      message: t("settings_keys_restart", {}, "Restart the app to apply the changes."),
      options: [
        { id: "restart", label: t("settings_keys_restart_now", {}, "Restart now") },
        { id: "later", label: t("update_later", {}, "Later") }
      ],
      returnFocusKey,
      onSelect: (option) => {
        if (option.id === "restart") {
          globalThis.location?.reload?.();
        }
        return true;
      }
    });
  };

  for (const row of KEY_ROWS) {
    this.actionMap.set(`keys:${row.name}`, () =>
      this.openTextDialog({
        title: row.title,
        value: keys[row.name] || "",
        secret: true,
        inputType: row.inputType || "text",
        returnFocusKey: `keys:${row.name}`,
        onSubmit: async (value) => {
          saveUserKey(row.name, value);
          // El diálogo de reinicio reemplaza al editor; return false evita que
          // submitTextDialog cierre el estado de "diálogo" recién abierto.
          promptRestart(`keys:${row.name}`);
          return false;
        }
      })
    );
  }

  this.actionMap.set("keys:tmdbValidate", async () => {
    if (this.activeSection !== "keys") return;
    this.keysTmdbStatus = t("settings_keys_tmdb_checking", {}, "Checking…");
    await this.render({ refreshModel: false });
    // La clave viaja solo en la petición; el resultado no la contiene.
    const result = await validateTmdbApiKey(getUserKeys().TMDB_API_KEY || "");
    if (this.activeSection !== "keys") return;
    if (result.ok) {
      this.keysTmdbStatus = t("settings_keys_tmdb_valid", {}, "✓ Valid key");
    } else if (result.reason === "missing") {
      this.keysTmdbStatus = t("settings_keys_tmdb_not_set", {}, "Set a TMDB key first");
    } else {
      this.keysTmdbStatus = t("settings_keys_tmdb_invalid", {}, "✗ Invalid or rejected key");
    }
    await this.render({ refreshModel: false });
  });

  this.actionMap.set("keys:clear", () =>
    this.openOptionDialog({
      title: t("settings_keys_clear_title", {}, "Clear saved keys"),
      message: t("settings_keys_clear_message", {}, "All keys saved on this TV will be removed."),
      options: [
        { id: "clear", label: t("common.clear", {}, "Clear"), destructive: true },
        { id: "cancel", label: t("common.cancel", {}, "Cancel") }
      ],
      returnFocusKey: "keys:clear",
      onSelect: (option) => {
        if (option.id === "clear") {
          clearUserKeys();
        }
        return true;
      }
    })
  );

  return `
      ${this.renderSectionHeader(sectionMeta)}
      <div class="settings-group-card settings-group-card-fill">
        <div class="settings-stack">
          ${KEY_ROWS.map((row) =>
            this.renderActionRow({
              focusKey: `keys:${row.name}`,
              title: row.title,
              subtitle: t(row.subtitleKey),
              value: maskValue(keys[row.name], notSet)
            })
          ).join("")}
          ${this.renderActionRow({
            focusKey: "keys:tmdbValidate",
            title: t("settings_keys_tmdb_check", {}, "Check TMDB key"),
            subtitle:
              this.keysTmdbStatus ||
              t("settings_keys_tmdb_validate_hint", {}, "Verify the saved key against the TMDB API")
          })}
          ${this.renderActionRow({
            focusKey: "keys:clear",
            title: t("settings_keys_clear_title", {}, "Clear saved keys"),
            subtitle: t(
              "settings_keys_clear_message",
              {},
              "All keys saved on this TV will be removed."
            )
          })}
        </div>
      </div>
    `;
}
