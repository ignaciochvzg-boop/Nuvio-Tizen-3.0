/* eslint-disable no-unused-vars */
import * as internals from "./settingsScreenContext.js";

// Settings section for the Tizen 3.0 community providers (ES5 runtime). It is
// off by default, ships no repository, and only appears when the ES5 engine is
// available (see js/core/plugins-es5/pluginEs5Manager.js).
export function renderCommunitySection(model = {}) {
  const { PluginEs5Manager, SECTION_META, t, escapeHtml } = internals;
  const section = SECTION_META.find((item) => item.id === "community");
  const state = PluginEs5Manager.getState();
  const supported = state.supported === true;
  const enabled = state.enabled === true;
  const repositories = Array.isArray(state.repositories) ? state.repositories : [];

  const showCommunityError = (message) => {
    this.openOptionDialog({
      title: t("settings.community.error.title", {}, "Community providers"),
      message: String(
        message || t("settings.community.error.generic", {}, "Something went wrong.")
      ),
      options: [{ id: "ok", label: t("common.close", {}, "Close") }],
      selectedId: "ok",
      returnFocusKey: this.contentFocusKey
    });
  };

  this.actionMap.set("community:enabled", () => {
    if (!supported) return;
    PluginEs5Manager.setEnabled(!PluginEs5Manager.isEnabled());
  });
  this.actionMap.set("community:add", () => {
    this.openTextDialog({
      title: t("settings.community.add.dialogTitle", {}, "Add community repository"),
      placeholder: t("settings.community.add.placeholder", {}, "https://example.com/manifest.json"),
      inputType: "url",
      returnFocusKey: "community:add",
      onSubmit: async (value) => {
        const url = String(value || "").trim();
        if (!url) return false;
        if (this.textDialog) {
          this.textDialog.statusMessage = t(
            "settings.community.add.saving",
            {},
            "Reading repository manifest..."
          );
          this.textDialog.statusKind = "info";
        }
        try {
          await PluginEs5Manager.addRepository(url);
          return true;
        } catch (error) {
          if (this.textDialog) {
            this.textDialog.statusMessage = String(error?.message || error || "Invalid repository");
            this.textDialog.statusKind = "error";
          }
          return false;
        }
      }
    });
  });

  const rows = repositories.map((repository) => {
    const enabledProviders = repository.providers.filter((provider) => provider.enabled).length;
    const totalProviders = repository.providers.length;
    this.actionMap.set(`community:repo:enabled:${repository.id}`, () => {
      PluginEs5Manager.setRepositoryEnabled(repository.id, !repository.enabled);
    });
    this.actionMap.set(`community:repo:providers:${repository.id}`, () => {
      const providers = repository.providers;
      if (!providers.length) {
        showCommunityError(
          t("settings.community.providers.empty", {}, "This repository declares no providers.")
        );
        return;
      }
      this.openMultiChoiceDialog({
        title: t(
          "settings.community.providers.dialogTitle",
          [repository.name],
          "Providers in %1$s"
        ),
        message: t(
          "settings.community.providers.dialogMessage",
          {},
          "Turn providers on or off. Only enabled providers run."
        ),
        options: providers.map((provider) => ({
          id: provider.id,
          label: provider.name,
          description: provider.supportedTypes.join(", ")
        })),
        selectedIds: providers
          .filter((provider) => provider.enabled)
          .map((provider) => provider.id),
        returnFocusKey: `community:repo:providers:${repository.id}`,
        onToggle: (selectedIds) => {
          const selected = new Set(selectedIds.map(String));
          providers.forEach((provider) => {
            PluginEs5Manager.setProviderEnabled(provider.id, selected.has(provider.id));
          });
        }
      });
    });
    this.actionMap.set(`community:repo:refresh:${repository.id}`, async () => {
      try {
        await PluginEs5Manager.refreshRepository(repository.id);
      } catch (error) {
        showCommunityError(error?.message || error);
      }
    });
    this.actionMap.set(`community:repo:remove:${repository.id}`, () => {
      this.openOptionDialog({
        title: t("settings.community.remove.title", {}, "Remove repository?"),
        message: t(
          "settings.community.remove.message",
          {},
          "%1$s and its providers will stop running.",
          [repository.name]
        ),
        options: [
          { id: "remove", label: t("settings.community.remove", {}, "Remove") },
          { id: "cancel", label: t("common.cancel", {}, "Cancel") }
        ],
        selectedId: "cancel",
        returnFocusKey: `community:repo:remove:${repository.id}`,
        onSelect: async (option) => {
          if (option.id === "remove") PluginEs5Manager.removeRepository(repository.id);
        }
      });
    });

    return `
        <div class="settings-subsection-card">
          <div class="settings-group-heading">
            <div>
              <div class="settings-group-title">${escapeHtml(repository.name)}</div>
              <div class="settings-group-subtitle">${escapeHtml(repository.url)}</div>
            </div>
            <span class="settings-row-value">${escapeHtml(
              t(
                "settings.community.providers.value",
                [enabledProviders, totalProviders],
                "%1$d/%2$d"
              )
            )}</span>
          </div>
          <div class="settings-stack">
            ${this.renderToggleRow({
              focusKey: `community:repo:enabled:${repository.id}`,
              title: t("settings.community.repositoryEnabled.title", {}, "Use this repository"),
              subtitle: t(
                "settings.community.repositoryEnabled.subtitle",
                {},
                "Disabled repositories keep their settings but do not run."
              ),
              checked: repository.enabled
            })}
            ${this.renderActionRow({
              focusKey: `community:repo:providers:${repository.id}`,
              title: t("settings.community.providers.title", {}, "Providers"),
              subtitle: t(
                "settings.community.providers.subtitle",
                {},
                "Choose which providers run for this repository"
              ),
              value: t(
                "settings.community.providers.value",
                [enabledProviders, totalProviders],
                "%1$d/%2$d"
              )
            })}
            ${this.renderActionRow({
              focusKey: `community:repo:refresh:${repository.id}`,
              title: t("settings.community.refresh", {}, "Refresh repository"),
              subtitle: t(
                "settings.community.refresh.subtitle",
                {},
                "Re-read its manifest and keep your provider choices"
              ),
              leadingIcon: "refresh"
            })}
            ${this.renderActionRow({
              focusKey: `community:repo:remove:${repository.id}`,
              title: t("settings.community.remove", {}, "Remove repository"),
              classes: "settings-community-remove",
              leadingIcon: "delete"
            })}
          </div>
        </div>
      `;
  });

  return `
      ${this.renderSectionHeader(section)}
      <div class="settings-group-card settings-group-card-fill">
        <div class="settings-stack">
          ${this.renderToggleRow({
            focusKey: "community:enabled",
            title: t("settings.community.enable.title", {}, "Community providers (beta)"),
            subtitle: t(
              "settings.community.enable.subtitle",
              {},
              "Run third-party ES5 stream providers on this TV"
            ),
            checked: enabled,
            disabled: !supported
          })}
          ${
            supported
              ? ""
              : `<p class="settings-row-subtitle">${escapeHtml(t("settings.community.notSupported", {}, "This TV does not support the community provider runtime."))}</p>`
          }
          <p class="settings-row-subtitle">${escapeHtml(
            t(
              "settings.community.notice",
              {},
              "Third-party providers are not part of Nuvio. Add only repositories you trust: their code runs on this TV and may access the network."
            )
          )}</p>
          ${this.renderActionRow({
            focusKey: "community:add",
            title: t("settings.community.add", {}, "Add repository"),
            subtitle: t(
              "settings.community.add.subtitle",
              {},
              "Paste the URL of a Nuvio-compatible manifest.json"
            ),
            leadingIcon: "add",
            disabled: !supported
          })}
          ${repositories.length ? rows.join("") : `<p class="settings-row-subtitle">${escapeHtml(t("settings.community.empty", {}, "No repositories added yet."))}</p>`}
        </div>
      </div>
    `;
}
