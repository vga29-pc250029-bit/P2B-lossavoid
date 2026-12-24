// 管理画面で開くたびに最新の店舗設定を読み直す。
(() => {
    const dialog = document.getElementById("equipment-dialog");
    const form = document.getElementById("equipment-form");
    const fields = form.querySelector("fieldset");
    const tebo = document.getElementById("tebo-count");
    const ih = document.getElementById("ih-count");
    const save = document.getElementById("equipment-save");
    const cancel = document.getElementById("equipment-close");
    const summary = document.getElementById("equipment-summary");
    const status = document.getElementById("equipment-status");
    let current;
    let request = 0;

    function display(settings) {
        current = settings;
        summary.textContent = `テボ ${settings.teboCount}個 ・ IH ${settings.ihCount}口`;
        document.getElementById("equipment-store").textContent = "店舗ID " + settings.storeId;
        tebo.value = settings.teboCount;
        ih.value = settings.ihCount;
        fields.disabled = false;
        status.textContent = "";
        updateControls();
    }

    function updateControls() {
        const valid = tebo.validity.valid && ih.validity.valid;
        save.disabled = fields.disabled || !valid ||
            (tebo.valueAsNumber === current.teboCount && ih.valueAsNumber === current.ihCount);
        status.textContent = valid ? "" : "1〜99の整数を入力してください。";
        for (const button of fields.querySelectorAll("[data-step]")) {
            const input = button.parentElement.querySelector("input");
            button.disabled = button.dataset.step === "-1" ? input.valueAsNumber <= 1 : input.valueAsNumber >= 99;
        }
    }

    async function load() {
        const id = ++request;
        fields.disabled = save.disabled = true;
        status.textContent = "読み込み中…";
        try {
            const settings = await window.oracleApi.getKitchenEquipment();
            if (id === request) display(settings);
        } catch {
            if (id !== request) return;
            status.textContent = "設定の取得に失敗しました。開き直してください。";
            summary.textContent = "設定を取得できませんでした";
        }
    }

    document.getElementById("equipment-open").addEventListener("click", () => {
        load();
        dialog.showModal();
    });
    cancel.addEventListener("click", () => dialog.close());
    dialog.addEventListener("cancel", event => {
        if (cancel.disabled) event.preventDefault();
    });
    fields.addEventListener("input", updateControls);
    fields.addEventListener("click", event => {
        const button = event.target.closest("[data-step]");
        if (!button) return;
        const input = button.parentElement.querySelector("input");
        input.stepUp(Number(button.dataset.step));
        updateControls();
    });
    form.addEventListener("submit", async event => {
        event.preventDefault();
        if (save.disabled || !form.reportValidity()) return;
        fields.disabled = save.disabled = cancel.disabled = true;
        status.textContent = "保存中…";
        try {
            display(await window.oracleApi.updateKitchenEquipment(tebo.valueAsNumber, ih.valueAsNumber));
            dialog.close();
            window.showToast("厨房設備設定を保存しました");
        } catch {
            fields.disabled = save.disabled = false;
            status.textContent = "保存できませんでした。もう一度お試しください。";
        } finally {
            cancel.disabled = false;
        }
    });
    load();
})();
