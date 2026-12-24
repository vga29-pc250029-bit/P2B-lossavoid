// 設備ごとの投入枠と同卓の完成時刻を考慮して、着手予定を計算する。全組合せの最適解を保証する方式ではなく、反復回数と完成差を結果に含める。
(function (root, factory) {
    const api = factory();
    if (typeof module === "object" && module.exports) module.exports = api;
    if (root) root.KitchenScheduler = api;
})(typeof window !== "undefined" ? window : globalThis, function () {
    "use strict";

    const DEFAULTS = {
        targetWaitMinutes: 12,
        firstBiteTargetMinutes: 6,
        syncAlignment: 0.7,
        starterSyncAlignment: 0,
        sideSyncAlignment: 0.9,
        // 同卓の完成合わせだけを理由に、短時間料理を長く待たせない。
        // 設備枠・在庫・投入済み予約による実待機は、この上限とは別に反映する。
        maxSynchronizationHoldSeconds: 20,
        // 1mの炉内を、搬送方向13cmの鉄板が隙間なく進む暫定値。
        // 実測後はここだけを変更すれば投入枠が再計算される。
        upperFeedSeconds: 23,
        lowerFeedSeconds: 43,
        largeBacklogThreshold: 30,
        workGroupMinTickets: 3,
        workGroupMaxTickets: 5,
        // 店舗教材の作業順を、同時刻表示だけでなく実際の着手順にも反映する。
        // 各工程の食材準備は並行できるため、ウェーブ間は短い5秒間隔とする。
        workWaveGapSeconds: 5,
        // 上下段で並行投入する組み合わせを除き、下段前菜をピザより先に仕上げる。
        starterBeforePizzaGapSeconds: 30
    };

    // 年間シミュレーションと共通の仮定。各店舗の実測値は stationCapacity で指定する。
    const STATION_CAPACITY = Object.freeze({
        PASTA: 4, IH: 5, HEAT: 1, COLD_PREP: 1, HOT_PLATING: 1, FLOOR_PREP: 1, OTHER: 1
    });

    // 調理時間_タイムテーブル.xlsx の投入/取出し時刻。手作業は時間未計測。
    const OVEN_TIMETABLE = {
        "1305": { resource: "OVEN_UPPER", seconds: 180, prep: "土鍋にスープとグランモラビアチーズを入れる", finish: "オリーブオイル・パセリをかける" },
        "1307": { resource: "OVEN_UPPER", seconds: 180, prep: "土鍋にスープ・スライスパン・グランモラビアチーズを入れる", finish: "オリーブオイル・パセリをかける" },
        "1401": { resource: "OVEN_LOWER", seconds: 330, prep: "辛味チキン4個を鉄板にのせる" },
        "1402": { resource: "OVEN_LOWER", seconds: 330, prep: "アロスティチーニ2本を鉄板にのせる", finish: "やみつきスパイスを添える" },
        "1452": { resource: "OVEN_LOWER", seconds: 330, prep: "アロスティチーニ4本を鉄板にのせる", finish: "やみつきスパイスを添える" },
        "1404": { resource: "OVEN_UPPER", seconds: 180, prep: "ポップコーンシュリンプ9個を鉄板にのせる", finish: "ドレッシングを添える" },
        "1405": { resource: "OVEN_LOWER", seconds: 330, prep: "エスカルゴを用意する" },
        "1407": { resource: "OVEN_UPPER", seconds: 180, prep: "ソーセージ5本とポテト2本を鉄板にのせる" },
        "1410": { resource: "OVEN_LOWER", seconds: 330, prep: "ムール貝4個を鉄板にのせる" },
        "1416": { resource: "OVEN_UPPER", seconds: 180, prep: "ポテト8本を鉄板にのせる" },
        "2203": { resource: "OVEN_UPPER", seconds: 180, prep: "ピザ生地にチーズとモッツァレラをのせる" },
        "2204": { resource: "OVEN_UPPER", seconds: 180, prep: "ピザ生地にチーズ・きのこ・野菜ペーストをのせる" },
        "2206": { resource: "OVEN_UPPER", seconds: 180, prep: "ピザ生地にチーズ・コーン・グランモラビアチーズをのせる" },
        "2208": { resource: "OVEN_UPPER", seconds: 180, prep: "ピザ生地にチーズとソーセージをのせる" },
        // システム検証用ルール。焼成済み在庫を使わず、注文ごとに上段1周（3分）で直接調理する。
        "2402": { resource: "OVEN_UPPER", seconds: 180, prep: "検証用チキンにポテト・コーンを盛る", finish: "野菜ペースト・ガルムソースをかける" },
        "2404": { resource: "OVEN_UPPER", seconds: 180, prep: "検証用チキンにピザソース・チーズ・ポテト・コーンを盛る", finish: "デミグラスソースをかける" },
        "2403": { resource: "OVEN_UPPER", seconds: 390, passes: 2, prep: "ハンバーグを鉄板にのせる", between: "ピザソース・チーズ・ポテト・コーンをのせる", finish: "デミグラスソース・パセリをかける" },
        "2406": { resource: "OVEN_UPPER", seconds: 390, passes: 2, passTrayUnits: [2, 1], prep: "ハンバーグと目玉焼き用の卵を別々の鉄板にのせる", between: "ポテト・コーンをのせ、卵を保温する", finish: "デミグラスソースと目玉焼きをのせる" },
        "2407": { resource: "OVEN_UPPER", seconds: 390, passes: 2, passTrayUnits: [2, 1], prep: "ハンバーグと目玉焼き用の卵を別々の鉄板にのせる", between: "ポテト・コーンをのせ、卵を保温する", finish: "野菜ペースト・ガルムソース・目玉焼きをのせる" },
        "2417": { resource: "OVEN_UPPER", seconds: 390, passes: 2, prep: "ラムの血を切り、鉄板にのせる", between: "ポテト・コーンをのせる", finish: "ラムを裏返し、やみつきココットを添える" },
        "2418": { resource: "OVEN_LOWER", seconds: 330, prep: "ハンバーグ・ポテト・コーン・辛味チキン2個・シュリンプ5個を盛る", finish: "具材を鉄板から離し、デミグラスソースをかける" },
        "3110": { resource: "OVEN_UPPER", seconds: 180, prep: "フォッカチオにオリーブオイルをかける" },
        "3111": { resource: "OVEN_UPPER", seconds: 180, prep: "フォッカチオにオリーブオイルをかける", finish: "ガーリックソースをかける" },
        "3112": { resource: "OVEN_UPPER", seconds: 180, prep: "フォッカチオにオリーブオイルをかける", finish: "シナモンをかける" },
        "3114": { resource: "OVEN_UPPER", seconds: 180, prep: "フォッカチオを裏面でのせ、ピザチーズ・グランモラビアチーズをかける" },
        "3214": { resource: "OVEN_UPPER", seconds: 180, prep: "シナモンフォッカチオを焼く", finish: "フロアでミルクジェラートとスプーンを添える" }
    };

    const PASTA_BOIL_SECONDS = 180;
    const SAUCE_IH_SECONDS = 60;
    const TWO_PASS_HAMBURGERS = new Set(["2403", "2406", "2407"]);
    const PASTA_SAUCE = {
        "2303": "塩オイルソース・フライドガーリック・唐辛子を炒める",
        "2317": "塩オイルソース・フライドガーリック・唐辛子を炒める",
        "2304": "トマトソース・パンチェッタを炒める",
        "2305": "カルボソースを温める",
        "2318": "カルボソースを温める",
        "2306": "ミートソースを温める",
        "2316": "ミートソースを温める",
        "2310": "塩オイルソース・ボンゴレ・フライドガーリックを温める",
        "2321": "きのこソース・ほうれん草を温める",
        "2325": "トマトソース・フライドガーリック・唐辛子を炒める",
        "2328": "イカ墨ソース・カットしたイカを温める"
    };
    const TARAKO_PASTA_CODES = new Set(["2301", "2320"]);
    const EGG_PASTA_CODES = new Set(["2316", "2317", "2318"]);
    const COLD_PLATES = {
        "1406": "小皿にわかめ・小エビ・ドレッシング・パプリカパウダーを盛る",
        "1408": "小皿にわかめ・チキン・ドレッシング・パプリカパウダーを盛る",
        "1413": "小皿に人参を盛り、オリーブオイル・パセリをかける",
        "1417": "小皿にミニトマト2個・モッツァレラ4個を盛り、オリーブオイル・パセリをかける",
        "1422": "ハモン・セラーヌを盛り、パセリをかける",
        "1423": "ハモン・セラーヌとモッツァレラ2個を盛り、パセリをかける"
    };
    const DORIA_CODES = new Set(["2101", "2103", "2108", "2110", "2115"]);
    const LONG_MEAT_CODES = new Set(["SYS_CHICKEN"]);
    const LOWER_STARTER_CODES = new Set(["1401", "1402", "1452", "1405", "1410"]);
    const LOWER_MEAT_CODES = new Set(["2418"]);
    const UPPER_TWO_PASS_MEAT_CODES = new Set(["2403", "2406", "2407", "2417"]);
    const UPPER_STARTER_CODES = new Set(["1305", "1307", "1404", "1407", "1416"]);
    const PIZZA_BREAD_CODES = new Set([
        "2203", "2204", "2206", "2208", "3110", "3111", "3112", "3114", "3214"
    ]);
    const PIZZA_CODES = new Set(["2203", "2204", "2206", "2208"]);
    const SALAD_TOPPINGS = new Map([["1202", "小エビ"], ["1205", "わかめ"], ["1209", "チキン"]]);
    const PHASE_LABELS = {
        PREP: "準備", TOPPING: "盛付", DRESSING: "ドレッシング", FINISH: "仕上げ",
        IN: "イン", HEAT: "加熱", OUT: "アウト", SERVE: "提供"
    };

    const RESOURCE_ORDER = {
        OVEN_LOWER: 0,
        OVEN_CHAIN: 1,
        OVEN_UPPER: 2,
        PASTA: 3,
        IH: 4,
        HEAT: 4,
        HOT_PLATING: 5,
        COLD_PREP: 6,
        FLOOR_PREP: 7,
        OTHER: 8
    };
    const STABLE_COLLATOR = new Intl.Collator("ja", { numeric: true });

    function normalizeCode(item) {
        return String(item.code ?? item.menuCode ?? "").trim();
    }

    function episodeKey(item, index = 0) {
        return `${String(item.orderId ?? `item-${index}`)}\u0000${String(item.table ?? "--")}`;
    }

    // 整理ボタンを押した瞬間に投入可能とはみなさず、食材・容器を準備する実作業分を確保する。
    // 実測値が揃うまでは、工程の複雑さに応じて10〜20秒の範囲で扱う。
    function preparationLeadSeconds(item, recipe) {
        const code = normalizeCode(item);
        if (LONG_MEAT_CODES.has(code) || DORIA_CODES.has(code) || PIZZA_BREAD_CODES.has(code) ||
            UPPER_TWO_PASS_MEAT_CODES.has(code) || code === "2418") return 20;
        if (String(recipe.resource || "").startsWith("OVEN_")) return 15;
        return 10;
    }

    // 手作業の時間は未計測のまま保持し、機器の加熱時間や「0秒」と混同しない。
    function withSteps(recipe, definitions) {
        const steps = definitions.map((step, index) => ({
            ...step,
            phaseLabel: PHASE_LABELS[step.phase],
            kind: step.phase === "HEAT" ? "equipment" : (step.phase === "SERVE" ? "handoff" : "manual"),
            durationSeconds: step.durationSeconds ?? null,
            dependsOn: step.dependsOn ? [...step.dependsOn] : (index === 0 ? [] : [definitions[index - 1].id])
        }));
        const ovenHandling = String(recipe.resource || "").startsWith("OVEN_") ?
            (Number(recipe.passes) > 1 ?
                "入口直前から投入し、ジャストアウト後はすぐに盛付して再投入する。食材をオーブン側に寄せ、コンベア幅内に収める" :
                "入口直前から投入する。食材をオーブン側に寄せ、コンベア幅内に収め、庫内へ押し込まない") : null;
        return {
            ...recipe,
            handlingInstruction: recipe.handlingInstruction || ovenHandling,
            steps,
            hasUntimedManualSteps: steps.some(step => step.kind === "manual" && step.durationSeconds === null)
        };
    }

    function detailedRecipe(code, fallbackMinutes) {
        const topping = SALAD_TOPPINGS.get(code);
        if (topping) {
            return withSteps({
                resource: "COLD_PREP", resourceLabel: "サラダ盛付",
                durationSeconds: Math.round(fallbackMinutes * 60),
                durationSource: "menu-master-estimate", provisional: true,
                trayUnits: 1, passes: 1,
                instruction: `${topping}をのせ、ドレッシング6周、パプリカパウダー`
            }, [
                { id: "salad-base", phase: "PREP", instruction: "サラダのベースを用意する" },
                { id: "salad-topping", phase: "TOPPING", instruction: `${topping}をのせる` },
                { id: "salad-dressing", phase: "DRESSING", instruction: "ドレッシングを6周かける", repetitions: 6 },
                { id: "salad-paprika", phase: "FINISH", instruction: "パプリカパウダーをかける" },
                { id: "serve", phase: "SERVE", instruction: "提供する" }
            ]);
        }
        if (code === "1301") {
            return withSteps({
                resource: "HOT_PLATING", resourceLabel: "温製スープ盛付",
                durationSeconds: Math.round(fallbackMinutes * 60),
                durationSource: "menu-master-estimate", provisional: true,
                trayUnits: 1, passes: 1,
                instruction: "温まっている個包装のスープを皿に入れる"
            }, [
                { id: "warm-packet", phase: "PREP", instruction: "温まっている個包装のスープを用意する" },
                { id: "plate-soup", phase: "TOPPING", instruction: "個包装のスープを皿に入れる" },
                { id: "serve", phase: "SERVE", instruction: "提供する" }
            ]);
        }
        if (!DORIA_CODES.has(code)) return null;
        const steps = [{ id: "prepared-dish", phase: "PREP", instruction: "事前準備品を用意する" }];
        if (code === "2108") {
            steps.push(
                { id: "pizza-cheese", phase: "TOPPING", instruction: "ピザチーズをのせる" },
                { id: "powdered-cheese", phase: "TOPPING", instruction: "粉チーズをのせる" }
            );
        }
        steps.push(
            { id: "oven-in", phase: "IN", instruction: "下段オーブンへ入れる" },
            { id: "oven-heat", phase: "HEAT", instruction: "下段オーブンで加熱する", durationSeconds: 330 },
            { id: "oven-out", phase: "OUT", instruction: "オーブンから取り出す" }
        );
        if (code === "2103") {
            steps.push({ id: "soft-egg", phase: "FINISH", instruction: "半熟卵をのせる" });
        }
        steps.push({ id: "serve", phase: "SERVE", instruction: "提供する" });
        return withSteps({
            resource: "OVEN_LOWER", resourceLabel: "下段オーブン 5:30",
            durationSeconds: 330, durationSource: "equipment-only",
            trayUnits: 1, passes: 1,
            instruction: code === "2103" ? "イン → アウト → 半熟卵をのせる" :
                (code === "2108" ? "ピザチーズ・粉チーズ → イン → アウト" : "事前準備品をイン → アウト")
        }, steps);
    }

    function timetableOvenRecipe(code) {
        if (code === "SYS_CHICKEN") {
            return withSteps({
                resource: "OVEN_CHAIN",
                resourceLabel: "下段オーブン 6:00 → 上段オーブン 3:00（計9:00）",
                durationSeconds: 540,
                durationSource: "two-oven-equipment-chain",
                trayUnits: 1,
                passes: 2,
                passOffsets: [0, 360],
                passResources: ["OVEN_LOWER", "OVEN_UPPER"],
                handlingInstruction: "下段で6分焼成後、取り出してすぐ上段へ移し、さらに3分焼成する。庫内へ押し込まない",
                instruction: "下段投入 → 6分焼成 → 上段へ移動 → 3分焼成 → 焼成状態を確認"
            }, [
                { id: "prepare", phase: "PREP", instruction: "焼成チキンを焼成容器にのせる" },
                { id: "lower-cycle", phase: "HEAT", instruction: "下段へ投入 → 6分焼成 → 取り出す", durationSeconds: 360 },
                { id: "upper-cycle", phase: "HEAT", instruction: "すぐ上段へ移動 → 3分焼成 → 取り出す", durationSeconds: 180 },
                { id: "finish-stock", phase: "FINISH", instruction: "焼成状態を確認し、焼成済み在庫へ補充する" }
            ]);
        }
        const entry = OVEN_TIMETABLE[code];
        if (!entry) return null;
        const lower = entry.resource === "OVEN_LOWER";
        const ovenName = lower ? "下段" : "上段";
        const passes = entry.passes || 1;
        const heatSeconds = passes === 2 ? 180 : entry.seconds;
        const steps = [
            { id: "prepare", phase: "PREP", instruction: entry.prep },
            { id: "oven-in-1", phase: "IN", instruction: `${ovenName}オーブンへ入れる` },
            { id: "oven-heat-1", phase: "HEAT", instruction: `${ovenName}オーブンで加熱する`, durationSeconds: heatSeconds },
            { id: "oven-out-1", phase: "OUT", instruction: "オーブンから取り出す" }
        ];
        if (passes === 2) {
            steps.push(
                { id: "between-passes", phase: "TOPPING", instruction: entry.between, durationSeconds: 30 },
                { id: "oven-in-2", phase: "IN", instruction: `${ovenName}オーブンへ再投入する` },
                { id: "oven-heat-2", phase: "HEAT", instruction: `${ovenName}オーブンで再加熱する`, durationSeconds: heatSeconds },
                { id: "oven-out-2", phase: "OUT", instruction: "オーブンから取り出す" }
            );
        }
        if (code === "2402" || code === "2404") {
            steps.splice(0, steps.length,
                { id: "prepare", phase: "PREP", instruction: entry.prep },
                { id: "oven-cycle", phase: "HEAT", instruction: `${ovenName}へ投入 → 3分焼成 → 取り出す`, durationSeconds: 180 },
                { id: "finish-serve", phase: "FINISH", instruction: `${entry.finish} → 提供する` }
            );
        } else {
            if (entry.finish) steps.push({ id: "finish", phase: "FINISH", instruction: entry.finish });
            steps.push({ id: "serve", phase: "SERVE", instruction: "提供する" });
        }
        const singlePassLabel = `${Math.floor(entry.seconds / 60)}:${String(entry.seconds % 60).padStart(2, "0")}`;
        const timeLabel = passes === 2 ? "3:00×2＋中間0:30" : singlePassLabel;
        return withSteps({
            resource: entry.resource,
            twoPassHamburger: TWO_PASS_HAMBURGERS.has(code),
            resourceLabel: `${ovenName}オーブン ${timeLabel}`,
            durationSeconds: entry.seconds,
            durationSource: passes === 2 ? "timetable-with-interpass" : "timetable-equipment",
            trayUnits: entry.passTrayUnits?.[0] || 1,
            passTrayUnits: entry.passTrayUnits ? [...entry.passTrayUnits] : undefined,
            passOffsets: passes === 2 ? [0, 210] : undefined,
            passes,
            instruction: `${entry.prep} → ${ovenName}投入${passes === 2 ? " → 中間盛付 → 再投入" : ""}${entry.finish ? ` → ${entry.finish}` : ""}`
        }, steps);
    }

    function timetablePastaRecipe(code, category) {
        const sauce = PASTA_SAUCE[code];
        if (!sauce && !TARAKO_PASTA_CODES.has(code) && category !== "pasta" && !/^23\d{2}$/.test(code)) return null;
        const penne = code === "2325" || code === "2328";
        const noodle = penne ? "ペンネ" : "スパゲッティ";
        const steps = [
            { id: "noodle-prep", phase: "PREP", instruction: `${noodle}をテボに入れる` },
            { id: "noodle-in", phase: "IN", instruction: `${noodle}を茹で始める` },
            { id: "noodle-heat", phase: "HEAT", instruction: `${noodle}を茹でる`, durationSeconds: PASTA_BOIL_SECONDS }
        ];
        if (sauce) {
            steps.push({
                id: "sauce-heat", phase: "HEAT", instruction: `${sauce}（麺と並行）`,
                durationSeconds: SAUCE_IH_SECONDS, dependsOn: ["noodle-in"]
            });
        }
        steps.push({
            id: "noodle-out", phase: "OUT", instruction: `${noodle}をテボから出す`,
            dependsOn: sauce ? ["noodle-heat", "sauce-heat"] : ["noodle-heat"]
        });
        const finish = TARAKO_PASTA_CODES.has(code) ?
            (code === "2320" ? "タラコソース・小エビ・のりをのせる" : "タラコソース・のりをのせる") :
            `ソースを麺と合わせる${EGG_PASTA_CODES.has(code) ? "。半熟卵をのせる" : ""}`;
        steps.push(
            { id: "finish", phase: "FINISH", instruction: finish },
            { id: "serve", phase: "SERVE", instruction: "提供する" }
        );
        return withSteps({
            resource: "PASTA",
            needsSauceIH: Boolean(sauce),
            sauceSeconds: sauce ? SAUCE_IH_SECONDS : 0,
            resourceLabel: sauce ? "麺3:00＋ソース1:00（並行）" : "麺3:00＋盛付",
            durationSeconds: PASTA_BOIL_SECONDS,
            durationSource: "timetable-equipment",
            trayUnits: 1, passes: 1,
            instruction: sauce ? "麺とソースを並行開始" : `麺を茹でて${finish}`
        }, steps);
    }

    // 商品ごとに設備・所要秒数・鉄板枚数・周回数を決める。未登録商品の推定や暫定工程は実測済みの値と区別する。
    function resolveRecipe(item) {
        const code = normalizeCode(item);
        const category = String(item.menuCategory || item.category || "").toLowerCase();
        const station = String(item.station || item.prepStation || "").toLowerCase();
        const fallbackMinutes = Math.max(0.5, Number(item.cookTime) || 0.5);
        const detailed = detailedRecipe(code, fallbackMinutes);
        if (detailed) return detailed;

        const oven = timetableOvenRecipe(code);
        if (oven) return oven;

        const pasta = timetablePastaRecipe(code, category);
        if (pasta) return pasta;

        if (COLD_PLATES[code]) {
            return withSteps({
                resource: "COLD_PREP", resourceLabel: "冷製盛付",
                durationSeconds: Math.round(fallbackMinutes * 60),
                durationSource: "menu-master-estimate", provisional: true,
                trayUnits: 1, passes: 1, instruction: COLD_PLATES[code]
            }, [
                { id: "plate", phase: "TOPPING", instruction: COLD_PLATES[code] },
                { id: "serve", phase: "SERVE", instruction: "提供する" }
            ]);
        }

        if (code === "1403") {
            return withSteps({
                resource: "IH", resourceLabel: "IH 1:30",
                durationSeconds: 90, durationSource: "timetable-equipment",
                trayUnits: 1, passes: 1, instruction: "ソース・ほうれん草・パンチェッタをIHで加熱"
            }, [
                { id: "pan", phase: "PREP", instruction: "フライパンにソテーソース・ほうれん草・パンチェッタを入れる" },
                { id: "timer", phase: "HEAT", instruction: "自動IHのタイマー加熱", durationSeconds: 60 },
                { id: "continuous", phase: "HEAT", instruction: "自動IHの連続加熱", durationSeconds: 30 },
                { id: "serve", phase: "SERVE", instruction: "提供する" }
            ]);
        }

        if (code === "1425") {
            return withSteps({
                resource: "HEAT", resourceLabel: "レンジ1:00＋盛付",
                durationSeconds: 90, durationSource: "timetable-total-approx", provisional: true,
                trayUnits: 1, passes: 1, instruction: "青豆をレンジで温め、半熟卵・チーズをのせる"
            }, [
                { id: "beans", phase: "PREP", instruction: "青豆を冷蔵庫から出す" },
                { id: "microwave", phase: "HEAT", instruction: "レンジで温める", durationSeconds: 60 },
                { id: "finish", phase: "FINISH", instruction: "小皿に移し、半熟卵・グランモラビアチーズをのせる" },
                { id: "serve", phase: "SERVE", instruction: "提供する" }
            ]);
        }

        if (["3101", "3102", "3103"].includes(code)) {
            return withSteps({
                resource: "FLOOR_PREP", resourceLabel: "フロア盛付",
                durationSeconds: Math.round(fallbackMinutes * 60),
                durationSource: "menu-master-estimate", provisional: true,
                trayUnits: 1, passes: 1, instruction: "ライスを盛る"
            }, [
                { id: "rice", phase: "TOPPING", instruction: "ライスを盛る" },
                { id: "serve", phase: "SERVE", instruction: "提供する" }
            ]);
        }

        if (station === "kitchen" && fallbackMinutes >= 5) {
            return {
                resource: "OVEN_LOWER",
                resourceLabel: "下段オーブン 5:30",
                durationSeconds: 330,
                trayUnits: 1,
                passes: 1,
                instruction: "下段へ投入（商品設定から推定）"
            };
        }

        if (station === "kitchen" && fallbackMinutes >= 3) {
            return {
                resource: "OVEN_UPPER",
                resourceLabel: "上段オーブン 3:00",
                durationSeconds: Math.round(fallbackMinutes * 60),
                trayUnits: 1,
                passes: 1,
                instruction: "上段へ投入（商品設定から推定）"
            };
        }

        const resource = station === "flor" || station === "floor" ? "FLOOR_PREP" :
            (station === "heat" ? "HEAT" : "OTHER");
        const resourceLabel = resource === "FLOOR_PREP" ? "フロア準備" :
            (resource === "HEAT" ? "ヒート台" : "その他工程");

        return {
            resource,
            resourceLabel,
            durationSeconds: Math.round(fallbackMinutes * 60),
            trayUnits: 1,
            passes: 1,
            instruction: `${resourceLabel}で調理`
        };
    }

    function stableCompare(a, b) {
        return STABLE_COLLATOR.compare(String(a ?? ""), String(b ?? ""));
    }

    function arrivalCompare(a, b) {
        if (a._createdAtMs !== b._createdAtMs) return a._createdAtMs - b._createdAtMs;
        const orderDiff = stableCompare(a.orderId, b.orderId);
        if (orderDiff) return orderDiff;
        const itemDiff = Number(a.itemIndex) - Number(b.itemIndex);
        if (Number.isFinite(itemDiff) && itemDiff) return itemDiff;
        return a._inputIndex - b._inputIndex;
    }

    // 店舗教材の作業順。上下段は別設備として並行させ、同じ設備内ではこの順で投入する。
    function cookingStage(item, recipe = item.recipe?.resource ? item.recipe : resolveRecipe(item)) {
        const code = normalizeCode(item);
        if (LONG_MEAT_CODES.has(code)) return { sequence: 1, label: "時間のかかる肉料理" };
        if (LOWER_STARTER_CODES.has(code)) return { sequence: 2, label: "下段の前菜" };
        if (/^12\d{2}$/.test(code) || COLD_PLATES[code]) {
            return { sequence: 2, label: "前菜（別設備で並行）" };
        }
        if (DORIA_CODES.has(code)) return { sequence: 3, label: "ドリア・グラタン" };
        if (LOWER_MEAT_CODES.has(code)) return { sequence: 4, label: "下段の肉料理" };
        if (UPPER_TWO_PASS_MEAT_CODES.has(code)) return { sequence: 5, label: "上段2周の肉料理" };
        if (UPPER_STARTER_CODES.has(code)) return { sequence: 6, label: "スープ・上段の前菜" };
        if (["PASTA", "IH", "HEAT", "HOT_PLATING"].includes(recipe.resource)) {
            return { sequence: 6, label: "麺・温製（別設備で並行）" };
        }
        if (PIZZA_BREAD_CODES.has(code)) return { sequence: 7, label: "ピザ・パン" };
        if (/^24\d{2}$/.test(code) && recipe.resource === "OVEN_UPPER") {
            return { sequence: 8, label: "上段1周の肉料理" };
        }
        return { sequence: 9, label: "その他" };
    }

    // 教材の8分類を、現場で順番に着手する6つの作業ウェーブへまとめる。
    // 冷製前菜・麺・温製は専用設備で動かせるため、オーブンの順番を待たず並行作業とする。
    function cookingWave(item, recipe = item.recipe?.resource ? item.recipe : resolveRecipe(item)) {
        const code = normalizeCode(item);
        const stage = cookingStage(item, recipe);
        if (/^12\d{2}$/.test(code) || COLD_PLATES[code] ||
            ["PASTA", "IH", "HEAT", "HOT_PLATING"].includes(recipe.resource)) {
            return { sequence: 0, label: "別設備で並行", parallel: true };
        }
        if (stage.sequence === 1) return { sequence: 1, label: "時間のかかる肉料理", parallel: false };
        if (stage.sequence === 2) return { sequence: 2, label: "下段の前菜", parallel: false };
        if (stage.sequence === 3 || stage.sequence === 4) {
            return { sequence: 3, label: "ドリア・グラタン／下段の肉料理", parallel: false };
        }
        if (stage.sequence === 5) return { sequence: 4, label: "上段2周の肉料理", parallel: false };
        if (stage.sequence === 6) return { sequence: 5, label: "スープ／上段の前菜", parallel: false };
        if (stage.sequence === 7 || stage.sequence === 8) {
            return { sequence: 6, label: "ピザ・パン／上段1周の肉料理", parallel: false };
        }
        return { sequence: 0, label: "別設備で並行", parallel: true };
    }

    // 公式クックメソッドの大分類。専用設備の料理はオーブン順を待たず並行し、
    // オーブン料理は「6分もの → 上段2周 → 上段1周」の順で着手する。
    function officialCookMethod(item, recipe = item.recipe?.resource ? item.recipe : resolveRecipe(item)) {
        const code = normalizeCode(item);
        if (!String(recipe.resource || "").startsWith("OVEN_")) {
            return { sequence: 0, label: "別設備で並行", parallel: true };
        }
        if (LONG_MEAT_CODES.has(code) || recipe.resource === "OVEN_LOWER" || recipe.resource === "OVEN_CHAIN") {
            return { sequence: 1, label: "6分もの", parallel: false };
        }
        if (recipe.resource === "OVEN_UPPER" && Number(recipe.passes) > 1) {
            return { sequence: 2, label: "上段2周", parallel: false };
        }
        return { sequence: 3, label: "上段1周", parallel: false };
    }

    function workPriority(item, recipe = item.recipe?.resource ? item.recipe : resolveRecipe(item)) {
        return cookingStage(item, recipe).sequence;
    }

    // 伝票を3〜5枚へ均等に区切る。6枚を5+1にせず3+3にすることで、孤立した伝票を作らない。
    function assignWorkGroups(orderedEpisodes, minimum = 3, maximum = 5) {
        const count = orderedEpisodes.length;
        if (!count) return new Map();
        const maxSize = Math.max(1, Math.floor(Number(maximum) || 5));
        const minSize = Math.min(maxSize, Math.max(1, Math.floor(Number(minimum) || 3)));
        let groupCount = Math.max(1, Math.ceil(count / maxSize));
        while (groupCount > 1 && Math.floor(count / groupCount) < minSize) groupCount -= 1;
        const baseSize = Math.floor(count / groupCount);
        const largerGroupCount = count % groupCount;
        const assignments = new Map();
        let offset = 0;
        for (let groupIndex = 0; groupIndex < groupCount; groupIndex += 1) {
            const size = baseSize + (groupIndex < largerGroupCount ? 1 : 0);
            orderedEpisodes.slice(offset, offset + size).forEach(episode => {
                assignments.set(episode, { number: groupIndex + 1, ticketCount: size, totalGroups: groupCount });
            });
            offset += size;
        }
        return assignments;
    }

    function priorityCompare(a, b) {
        if (a._arrivalMode && b._arrivalMode) return arrivalCompare(a, b);
        const aOverdue = a._slackSeconds < 0 ? 0 : 1;
        const bOverdue = b._slackSeconds < 0 ? 0 : 1;
        if (aOverdue !== bOverdue) return aOverdue - bOverdue;
        if (a._officialMethod.sequence !== b._officialMethod.sequence) {
            return a._officialMethod.sequence - b._officialMethod.sequence;
        }
        if (a._workPriority !== b._workPriority) return a._workPriority - b._workPriority;
        if (a._workGroupNumber !== b._workGroupNumber) {
            return a._workGroupNumber - b._workGroupNumber;
        }
        if (a._priorityStrategy === "short-ticket" && b._priorityStrategy === "short-ticket" &&
            a._recipe.resource === b._recipe.resource && a._ticketWorkSeconds !== b._ticketWorkSeconds) {
            return a._ticketWorkSeconds - b._ticketWorkSeconds;
        }
        if (a._episodePriorityRank !== b._episodePriorityRank) {
            return a._episodePriorityRank - b._episodePriorityRank;
        }
        if (a._slackSeconds !== b._slackSeconds) return a._slackSeconds - b._slackSeconds;
        if (a._createdAtMs !== b._createdAtMs) return a._createdAtMs - b._createdAtMs;
        if (a._desiredStartSeconds !== b._desiredStartSeconds) {
            return a._desiredStartSeconds - b._desiredStartSeconds;
        }
        if (a._recipe.durationSeconds !== b._recipe.durationSeconds) {
            return b._recipe.durationSeconds - a._recipe.durationSeconds;
        }
        const tableDiff = stableCompare(a.table, b.table);
        if (tableDiff) return tableDiff;
        const orderDiff = stableCompare(a.orderId, b.orderId);
        if (orderDiff) return orderDiff;
        return stableCompare(a.itemId ?? a.itemIndex, b.itemId ?? b.itemIndex);
    }

    // 辛いチキンとドリアは下段、コーンのピザは上段。再整理時には投入済みの品も数える。
    function parallelPizzaTickets(items, locked) {
        const menus = new Map();
        for (const item of [...items, ...locked]) {
            const code = normalizeCode(item);
            if (item.orderId == null || !["1401", "2101", "2206"].includes(code)) continue;
            const key = episodeKey(item);
            if (!menus.has(key)) menus.set(key, new Set());
            menus.get(key).add(code);
        }
        return new Set([...menus].filter(([, codes]) => codes.size === 3).map(([key]) => key));
    }

    // 別注文を同じ卓だけで束ねず、伝票内の長い工程を起点に短い工程を部分的に遅らせる。
    function prepare(items, nowMs, settings) {
        const parallelTickets = parallelPizzaTickets(items, settings.lockedOvenItems || []);
        const enriched = items.map((item, index) => {
            const recipe = resolveRecipe(item);
            const prepLeadSeconds = preparationLeadSeconds(item, recipe);
            return {
                ...item,
                _inputIndex: index,
                _arrivalMode: settings.orderingStrategy === "arrival",
                _recipe: recipe,
                _prepLeadSeconds: prepLeadSeconds,
                _officialMethod: officialCookMethod(item, recipe),
                _workPriority: workPriority(item, recipe),
                _createdAtMs: Number(item.createdAtMs) || nowMs,
                _table: String(item.table ?? "--"),
                _episode: episodeKey(item, index)
            };
        });

        const longestByEpisode = new Map();
        const oldestByEpisode = new Map();
        const feedUnitsByEpisodeResource = new Map();
        for (const task of enriched) {
            const locked = settings.episodeCriticalSeconds instanceof Map ?
                settings.episodeCriticalSeconds.get(task._episode) :
                settings.episodeCriticalSeconds?.[task._episode];
            longestByEpisode.set(
                task._episode,
                Math.max(longestByEpisode.get(task._episode) || 0, task._recipe.durationSeconds,
                    Number.isFinite(Number(locked)) ? Number(locked) : 0)
            );
            oldestByEpisode.set(
                task._episode,
                Math.min(oldestByEpisode.get(task._episode) ?? Number.POSITIVE_INFINITY, task._createdAtMs)
            );
            if (task._recipe.resource.startsWith("OVEN_")) {
                const key = `${task._episode}\u0000${task._recipe.resource}`;
                const units = (task._recipe.passTrayUnits || [task._recipe.trayUnits || 1])
                    .reduce((sum, value) => sum + value, 0);
                feedUnitsByEpisodeResource.set(key,
                    (feedUnitsByEpisodeResource.get(key) || 0) +
                    Math.max(1, Math.ceil(Number(task.qty) || 1)) * units);
            }
        }

        const earlySnackByEpisode = new Map();
        for (const task of enriched) {
            if (!COLD_PLATES[normalizeCode(task)] || longestByEpisode.get(task._episode) < 300 ||
                task._recipe.durationSeconds > settings.firstBiteTargetMinutes * 60) continue;
            const previous = earlySnackByEpisode.get(task._episode);
            if (!previous || task._recipe.durationSeconds < previous._recipe.durationSeconds) {
                earlySnackByEpisode.set(task._episode, task);
            }
        }

        // A common ticket order across resources prevents cross-oven priority cycles.
        const orderedEpisodes = [...longestByEpisode.keys()]
            .sort((a, b) => {
                    const aSlack = (oldestByEpisode.get(a) + settings.targetWaitMinutes * 60000 - nowMs) / 1000 -
                        longestByEpisode.get(a);
                    const bSlack = (oldestByEpisode.get(b) + settings.targetWaitMinutes * 60000 - nowMs) / 1000 -
                        longestByEpisode.get(b);
                    const aOverdue = aSlack < 0 ? 0 : 1;
                    const bOverdue = bSlack < 0 ? 0 : 1;
                    if (aOverdue !== bOverdue) return aOverdue - bOverdue;
                    if (aSlack !== bSlack) return aSlack - bSlack;
                    if (oldestByEpisode.get(a) !== oldestByEpisode.get(b)) {
                        return oldestByEpisode.get(a) - oldestByEpisode.get(b);
                    }
                    return stableCompare(a, b);
                });
        const episodePriority = new Map(orderedEpisodes.map((episode, index) => [episode, index]));
        const workGroups = assignWorkGroups(
            orderedEpisodes,
            settings.workGroupMinTickets,
            settings.workGroupMaxTickets
        );

        // 全伝票で実在する公式区分だけを詰める。作業組が違っても後段の料理が
        // 先行区分を追い越さず、存在しない区分の待ち時間は作らない。
        const officialSequences = [...new Set(enriched
            .filter(task => !task._officialMethod.parallel)
            .map(task => task._officialMethod.sequence))].sort((a, b) => a - b);
        const officialRankBySequence = new Map(officialSequences.map((sequence, index) => [sequence, index]));
        const firstOfficialSequence = officialSequences[0];
        const officialBaseLeadSeconds = firstOfficialSequence == null ? 0 : Math.max(
            ...enriched
                .filter(task => task._officialMethod.sequence === firstOfficialSequence)
                .map(task => task._prepLeadSeconds)
        );

        return enriched.map(task => {
            const stage = cookingStage(task, task._recipe);
            const wave = cookingWave(task, task._recipe);
            const officialMethod = task._officialMethod;
            const workGroup = workGroups.get(task._episode) || { number: 1, ticketCount: 1, totalGroups: 1 };
            const parallelPizza = !task._arrivalMode && (
                (normalizeCode(task) === "2206" && parallelTickets.has(task._episode)) ||
                settings._parallelPizzaIndexes?.has(task._inputIndex) === true
            );
            const waveRank = officialMethod.parallel || parallelPizza ? 0 :
                (officialRankBySequence.get(officialMethod.sequence) ?? 0);
            const waveLaunchSeconds = officialMethod.parallel || settings.orderingStrategy === "arrival" ?
                task._prepLeadSeconds :
                Math.max(task._prepLeadSeconds,
                    officialBaseLeadSeconds +
                        waveRank * settings.workWaveGapSeconds);
            const earlySnack = earlySnackByEpisode.get(task._episode) === task;
            const hasStarter = earlySnackByEpisode.has(task._episode);
            const isRiceSide = /^310[123]$/.test(normalizeCode(task));
            const episodeSyncAlignment = hasStarter ?
                (isRiceSide ? settings.sideSyncAlignment : settings.starterSyncAlignment) : settings.syncAlignment;
            const episodeCriticalSeconds = longestByEpisode.get(task._episode) || task._recipe.durationSeconds;
            const dueAtMs = task._createdAtMs + settings.targetWaitMinutes * 60000;
            const anchoredFinishSeconds = episodeTargetFinishSeconds(settings, task);
            const allowedLeadSeconds = (1 - episodeSyncAlignment) *
                (episodeCriticalSeconds - task._recipe.durationSeconds);
            const itemNotBeforeSeconds = Math.max(0, Number(task.notBeforeSeconds) || 0);
            const synchronizedStartSeconds = earlySnack ? task._prepLeadSeconds :
                (anchoredFinishSeconds > 0 ?
                    anchoredFinishSeconds - task._recipe.durationSeconds - allowedLeadSeconds :
                    episodeSyncAlignment * (episodeCriticalSeconds - task._recipe.durationSeconds));
            const maxSynchronizationStartSeconds = Math.max(
                itemNotBeforeSeconds,
                waveLaunchSeconds + (parallelPizza ? 0 : settings.maxSynchronizationHoldSeconds)
            );
            const desiredStartSeconds = Math.max(
                itemNotBeforeSeconds,
                waveLaunchSeconds,
                Math.min(synchronizedStartSeconds, maxSynchronizationStartSeconds)
            );
            const feedSeconds = task._recipe.resource === "OVEN_LOWER" ?
                settings.lowerFeedSeconds : settings.upperFeedSeconds;
            const feedUnits = feedUnitsByEpisodeResource.get(
                `${task._episode}\u0000${task._recipe.resource}`) || 1;
            return {
                ...task,
                _earlySnack: earlySnack,
                _parallelPizza: parallelPizza,
                _officialMethod: officialMethod,
                _cookingStage: stage,
                _cookingWave: wave,
                _workWaveRank: waveRank,
                _waveLaunchSeconds: waveLaunchSeconds,
                _workGroupNumber: workGroup.number,
                _workGroupTicketCount: workGroup.ticketCount,
                _workGroupTotal: workGroup.totalGroups,
                _priorityStrategy: settings.priorityStrategy,
                _ticketWorkSeconds: task._recipe.durationSeconds +
                    Math.ceil(Math.max(0, feedUnits - 2) / 2) * feedSeconds -
                    Math.max(0, (nowMs - task._createdAtMs) / 1000) * settings.shortTicketAgeWeight,
                _episodeSyncAlignment: episodeSyncAlignment,
                _episodePriorityRank: episodePriority.get(task._episode),
                _episodeCriticalSeconds: episodeCriticalSeconds,
                _preparationLeadSeconds: task._prepLeadSeconds,
                _baseDesiredStartSeconds: desiredStartSeconds,
                _desiredStartSeconds: desiredStartSeconds,
                _maxSynchronizationStartSeconds: maxSynchronizationStartSeconds,
                _slackSeconds: (dueAtMs - nowMs) / 1000 - episodeCriticalSeconds,
                _dueAtMs: dueAtMs
            };
        });
    }

    function partnerCompare(seed, a, b) {
        if (seed._arrivalMode) return arrivalCompare(a, b);
        const aSameEpisode = a._episode === seed._episode ? 0 : 1;
        const bSameEpisode = b._episode === seed._episode ? 0 : 1;
        if (aSameEpisode !== bSameEpisode) return aSameEpisode - bSameEpisode;
        const aSameTable = a._table === seed._table ? 0 : 1;
        const bSameTable = b._table === seed._table ? 0 : 1;
        if (aSameTable !== bSameTable) return aSameTable - bSameTable;
        const aSlackDistance = Math.abs(a._slackSeconds - seed._slackSeconds);
        const bSlackDistance = Math.abs(b._slackSeconds - seed._slackSeconds);
        if (aSlackDistance !== bSlackDistance) return aSlackDistance - bSlackDistance;
        return priorityCompare(a, b);
    }

    function resourceNotBeforeSeconds(settings, resource) {
        const constraint = settings.resourceNotBeforeSeconds;
        if (Number.isFinite(Number(constraint))) return Math.max(0, Number(constraint));
        if (!constraint || typeof constraint !== "object") return 0;
        const value = constraint[resource] ?? constraint.default ?? 0;
        return Number.isFinite(Number(value)) ? Math.max(0, Number(value)) : 0;
    }

    function episodeTargetFinishSeconds(settings, task) {
        const targets = settings.episodeTargetFinishSeconds;
        const value = targets instanceof Map ? targets.get(task._episode) : targets?.[task._episode];
        if (Number.isFinite(Number(value))) return Math.max(0, Number(value));
        const legacy = settings.tableTargetFinishSeconds;
        const legacyValue = legacy instanceof Map ? legacy.get(task._table) : legacy?.[task._table];
        return Number.isFinite(Number(legacyValue)) ? Math.max(0, Number(legacyValue)) : 0;
    }

    function lockedStarterFinishSeconds(settings, task) {
        const finishes = settings.episodeStarterFinishSeconds;
        const value = finishes instanceof Map ? finishes.get(task._episode) : finishes?.[task._episode];
        return Number.isFinite(Number(value)) ? Math.max(0, Number(value)) : 0;
    }

    // 既に投入された枠を予約として読み込み、左右の容量と投入間隔に矛盾がある予約は拒否する。
    function fixedReservations(settings, resource, feedSeconds) {
        if (!Array.isArray(settings.fixedReservations)) return [];
        const byTime = new Map();
        for (const reservation of settings.fixedReservations) {
            if (!reservation || reservation.resource !== resource) continue;
            const time = Number(reservation.startSeconds);
            const usedUnits = Number(reservation.trayUnits ?? 1);
            if (!Number.isFinite(time) || time < 0) {
                throw new RangeError(`${resource} の固定予約時刻が不正です`);
            }
            if (!Number.isInteger(usedUnits) || usedUnits < 1 || usedUnits > 2) {
                throw new RangeError(`${resource} の固定予約レーン数が不正です`);
            }
            const slot = byTime.get(time) || { time, usedUnits: 0, fixed: true, lane: reservation.lane };
            slot.usedUnits += usedUnits;
            byTime.set(time, slot);
        }

        const reservations = [...byTime.values()].sort((a, b) => a.time - b.time);
        if (reservations.some(slot => slot.usedUnits > 2)) {
            throw new RangeError(`${resource} の固定予約が2レーンを超えています`);
        }

        for (let index = 1; index < reservations.length; index += 1) {
            if (reservations[index].time - reservations[index - 1].time < feedSeconds - 1e-9) {
                throw new RangeError(`${resource} の固定予約が投入間隔を満たしていません`);
            }
        }
        return reservations;
    }

    function passStarts(task, firstStartSeconds) {
        const passes = Math.max(1, Number(task._recipe.passes) || 1);
        return Array.from({ length: passes }, (_, index) =>
            firstStartSeconds + (task._recipe.passOffsets?.[index] ??
                index * task._recipe.durationSeconds / passes)
        );
    }

    function sameTime(a, b) {
        return Math.abs(a - b) <= 1e-9;
    }

    function slotPosition(slots, time) {
        let low = 0;
        let high = slots.length;
        while (low < high) {
            const middle = (low + high) >>> 1;
            if (slots[middle].time < time) low = middle + 1;
            else high = middle;
        }
        return low;
    }

    function slotAt(slots, time) {
        const position = slotPosition(slots, time);
        if (position < slots.length && sameTime(slots[position].time, time)) return slots[position];
        if (position > 0 && sameTime(slots[position - 1].time, time)) return slots[position - 1];
        return undefined;
    }

    // 各周で衝突する直前・直後の予約だけを見る。次の予約に相乗り可能なら
    // その時刻まで、満杯なら投入間隔の分だけ先へ進める。それより手前には合法な枠がない。
    function nextPassBoundary(recipe, offsets, start, slots, pitch) {
        let next = start;
        for (let index = 0; index < offsets.length; index++) {
            const offset = offsets[index];
            const time = start + offset;
            const units = recipe.passTrayUnits?.[index] || recipe.trayUnits || 1;
            const position = slotPosition(slots, time);
            for (let i = Math.max(0, position - 1); i <= position && i < slots.length; i++) {
                const slot = slots[i];
                if (Math.abs(slot.time - time) >= pitch - 1e-9) continue;
                const canShare = slot.usedUnits + units <= 2;
                if (sameTime(slot.time, time) && canShare) continue;
                const boundary = canShare && slot.time > time ? slot.time : slot.time + pitch;
                next = Math.max(next, boundary - offset);
            }
        }
        return next;
    }

    function earliestFeasibleStart(task, minimumStartSeconds, slots, feedSeconds) {
        const offsets = passStarts(task, 0);
        if (offsets.some((offset, i) => i && offset - offsets[i - 1] < feedSeconds - 1e-9)) {
            throw new RangeError("オーブンの周回時間が投入間隔より短くなっています");
        }
        let start = Math.max(0, minimumStartSeconds);
        // 同じ予約と周回の組につき、相乗りと通過後の最大2境界。
        for (let step = 0; step <= 2 * slots.length * offsets.length; step++) {
            const next = nextPassBoundary(task._recipe, offsets, start, slots, feedSeconds);
            if (next === start) return start;
            start = next;
        }
        throw new Error("オーブン投入枠を確保できませんでした");
    }

    function reserveTaskPasses(task, firstStartSeconds, slots) {
        const starts = passStarts(task, firstStartSeconds);
        const lanes = [];

        for (let index = 0; index < starts.length; index += 1) {
            const start = starts[index];
            const units = task._recipe.passTrayUnits?.[index] || task._recipe.trayUnits || 1;
            let slot = slotAt(slots, start);
            const usedBefore = slot ? slot.usedUnits : 0;
            // 再整理時にはレーン2だけが予約済みのケースもある。
            lanes.push(units === 2 ? "左右" : usedBefore && Number(slot.lane) !== 2 ? "2" : "1");
            if (slot) {
                slot.usedUnits += units;
            } else {
                slot = { time: start, usedUnits: units, fixed: false };
                slots.splice(slotPosition(slots, start), 0, slot);
            }
        }
        return { starts, lanes, units: starts.map((_, index) =>
            task._recipe.passTrayUnits?.[index] || task._recipe.trayUnits || 1) };
    }

    // 数量分の物理的な鉄板と複数周回を配置し、表示時には元の明細単位へ集約する。
    function scheduleOven(tasks, resource, feedSeconds, settings) {
        // One order-detail row may represent several physical trays. Expand it
        // only inside the oven model, then collapse it back to one KDS row.
        const remaining = tasks.flatMap(task => {
            const quantity = Math.max(1, Math.ceil(Number(task.qty) || 1));
            return Array.from({ length: quantity }, (_, unitIndex) => ({
                ...task,
                _sourceTask: task,
                _unitIndex: unitIndex
            }));
        });
        const scheduledUnits = [];
        const slots = fixedReservations(settings, resource, feedSeconds);
        const notBefore = resourceNotBeforeSeconds(settings, resource);
        let cursorSeconds = Math.max(notBefore, Math.min(...remaining.map(task => task._desiredStartSeconds)));

        function scheduleAt(task, startSeconds) {
            const reservation = reserveTaskPasses(task, startSeconds, slots);
            scheduledUnits.push({
                ...task,
                scheduleStartSeconds: startSeconds,
                scheduleFinishSeconds: startSeconds + task._recipe.durationSeconds,
                ovenPassStartSeconds: reservation.starts,
                ovenPassLanes: reservation.lanes,
                lane: reservation.units[0] === 2 ? "左右" : reservation.lanes[0]
            });
            if (!settings.packingOrder) remaining.splice(remaining.indexOf(task), 1);
        }

        // 2周目を含めて先に枠を確保し、後続の皿は先頭から空きを探し直す。
        // 先頭の皿が両レーンを必要とする場合も、手前の片側の空きを捨てない。
        if (settings.packingOrder) {
            remaining.sort((a, b) => {
                if (settings.packingOrder === "stable") {
                    const advanceA = a._advanceSeconds[a._unitIndex];
                    const advanceB = b._advanceSeconds[b._unitIndex];
                    return a._feedRank - b._feedRank ||
                        (a._previousStarts[a._unitIndex] - advanceA) - (b._previousStarts[b._unitIndex] - advanceB) ||
                        advanceB - advanceA;
                }
                const bothTwoPass = a._recipe.passes === 2 && b._recipe.passes === 2;
                if (bothTwoPass && (a._slackSeconds < 0) === (b._slackSeconds < 0)) {
                    const width = a._recipe.trayUnits - b._recipe.trayUnits;
                    if (width) return settings.packingOrder === "narrow" ? width : -width;
                }
                return priorityCompare(a, b);
            });
            for (const task of remaining) {
                const start = earliestFeasibleStart(task, Math.max(notBefore, task._desiredStartSeconds),
                    slots, feedSeconds);
                scheduleAt(task, start);
            }
        } else {
            remaining.sort(priorityCompare);
        }

        while (!settings.packingOrder && remaining.length) {
            const earliestDesired = Math.max(
                notBefore,
                Math.min(...remaining.map(task => task._desiredStartSeconds))
            );
            cursorSeconds = Math.max(cursorSeconds, earliestDesired);

            const seed = remaining.find(task => task._desiredStartSeconds <= cursorSeconds + 1e-9);
            const seedStart = earliestFeasibleStart(
                seed,
                Math.max(cursorSeconds, seed._desiredStartSeconds, notBefore),
                slots,
                feedSeconds
            );
            scheduleAt(seed, seedStart);

            if (seed._recipe.trayUnits === 1) {
                let partner;
                for (const task of remaining) {
                    if (task._recipe.trayUnits !== 1 || task._desiredStartSeconds > cursorSeconds + 1e-9 ||
                        (partner && partnerCompare(seed, task, partner) >= 0)) continue;
                    if (nextPassBoundary(task._recipe, passStarts(task, 0), seedStart, slots, feedSeconds) === seedStart) {
                        partner = task;
                    }
                }
                if (partner) scheduleAt(partner, seedStart);
            }

            cursorSeconds = seedStart;
        }

        const scheduledByInput = new Map();
        for (const unit of scheduledUnits) {
            const key = unit._sourceTask._inputIndex;
            if (!scheduledByInput.has(key)) {
                scheduledByInput.set(key, {
                    ...unit._sourceTask,
                    scheduleStartSeconds: unit.scheduleStartSeconds,
                    scheduleFinishSeconds: unit.scheduleFinishSeconds,
                    ovenPassStartSeconds: [],
                    ovenPassLanes: [],
                    ovenFeedEvents: [],
                    lane: "-"
                });
            }
            const aggregate = scheduledByInput.get(key);
            aggregate.scheduleStartSeconds = Math.min(
                aggregate.scheduleStartSeconds,
                unit.scheduleStartSeconds
            );
            aggregate.scheduleFinishSeconds = Math.max(
                aggregate.scheduleFinishSeconds,
                unit.scheduleFinishSeconds
            );
            unit.ovenPassStartSeconds.forEach((startSeconds, passIndex) => {
                aggregate.ovenPassStartSeconds.push(startSeconds);
                aggregate.ovenPassLanes.push(unit.ovenPassLanes[passIndex]);
                aggregate.ovenFeedEvents.push({
                    startSeconds,
                    pass: passIndex + 1,
                    unit: unit._unitIndex + 1,
                    trayUnits: unit._recipe.passTrayUnits?.[passIndex] || unit._recipe.trayUnits,
                    lane: unit.ovenPassLanes[passIndex]
                });
            });
        }

        const scheduled = [...scheduledByInput.values()];
        indexOvenBatches(scheduled);
        return scheduled;
    }

    function indexOvenBatches(scheduled) {
        scheduled.forEach(task => {
            task.ovenFeedEvents.sort((a, b) =>
                a.startSeconds - b.startSeconds || a.pass - b.pass || a.unit - b.unit
            );
            task.ovenPassStartSeconds = task.ovenFeedEvents.map(event => event.startSeconds);
            task.ovenPassLanes = task.ovenFeedEvents.map(event => event.lane);
            task.lane = task.ovenFeedEvents.length === task._recipe.passes ?
                task.ovenFeedEvents[0].lane : "複数";
        });

        const batchStarts = [...new Set(scheduled.map(task => task.scheduleStartSeconds))]
            .sort((a, b) => a - b);
        const batchByStart = new Map(batchStarts.map((start, index) => [start, index + 1]));
        scheduled.forEach(task => {
            task.batchNumber = batchByStart.get(task.scheduleStartSeconds);
        });

    }

    // 減設前の計画で台数外のレーンが使用中なら、その作業が終わるまで新しい枠を重ねない。
    function stationAvailability(settings, resource) {
        const capacity = settings.stationCapacity[resource];
        const busy = settings.stationBusyUntilSeconds?.[resource] || [];
        const floor = Math.max(resourceNotBeforeSeconds(settings, resource),
            busy.slice(capacity).reduce((max, value) => Math.max(max, Number(value) || 0), 0));
        return Array.from({ length: capacity }, (_, index) => Math.max(floor, Number(busy[index]) || 0));
    }

    // 伝票内のパスタがちょうど2皿なら、2明細でも旧形式の数量2でも一組で予約する。
    function pastaPairs(queue, settings, ovens) {
        const tickets = new Map();
        for (const task of queue) {
            if (task._recipe.resource !== "PASTA" || task.pastaPair === false) continue;
            if (!tickets.has(task._episode)) tickets.set(task._episode, []);
            tickets.get(task._episode).push(task);
        }
        const pairs = new Map();
        const secondPasses = new Map(Object.entries(settings.episodeHamburgerPasses || {}));
        for (const row of ovens) {
            if (!row._recipe.twoPassHamburger || !tickets.has(row._episode)) continue;
            const times = row.ovenFeedEvents.filter(event => event.pass === 2).map(event => event.startSeconds);
            secondPasses.set(row._episode, [...(secondPasses.get(row._episode) || []), ...times]);
        }
        for (const [episode, rows] of tickets) {
            if (rows.reduce((sum, row) => sum + Math.max(1, Number(row.qty) || 1), 0) !== 2) continue;
            const units = [rows[0], rows[1] || rows[0]];
            const sauces = units.filter(row => row._recipe.needsSauceIH).length;
            const passes = secondPasses.get(episode);
            // 3名分の主菜。準備時間と既存予約は守り、任意の同期待ちより2周目を優先する。
            if (passes?.length === 1 && rows.every(row => Number(row.guestCount) === 3)) {
                for (const row of rows) {
                    row._hamburgerPass = passes[0];
                    row._desiredStartSeconds = Math.max(passes[0], row._waveLaunchSeconds, Number(row.notBeforeSeconds) || 0);
                }
            }
            if (settings.stationCapacity.PASTA < 2 || settings.stationCapacity.IH < sauces) continue;
            pairs.set(rows[0], { units, sauces });
        }
        return pairs;
    }

    // テボとソース用IHは同時に予約する。IH待ちでテボだけを先に占有しない。
    function scheduleOther(tasks, resource, settings, ovens = []) {
        const readyOrder = (a, b) => a._desiredStartSeconds - b._desiredStartSeconds || priorityCompare(a, b);
        const capacity = settings.stationCapacity[resource];
        if (!Number.isInteger(capacity) || capacity < 1) {
            const notBefore = resourceNotBeforeSeconds(settings, resource);
            return [...tasks].sort(readyOrder).map((task, index) => {
                const start = Math.max(notBefore, task._desiredStartSeconds);
                return { ...task, scheduleStartSeconds: start,
                    scheduleFinishSeconds: start + task._recipe.durationSeconds, batchNumber: index + 1, lane: "-" };
            });
        }
        const free = stationAvailability(settings, resource);
        const ih = resource === "PASTA" ? stationAvailability(settings, "IH") : null;
        let queue = [...tasks].sort(readyOrder).map(task => ({
            ...task, stationEvents: [], scheduleStartSeconds: Infinity, scheduleFinishSeconds: 0, lane: "-"
        }));
        const pairs = ih && settings.orderingStrategy !== "arrival" ? pastaPairs(queue, settings, ovens) : new Map();
        if (ih) queue.sort(readyOrder);
        if (pairs.size) {
            const paired = new Set([...pairs.values()].flatMap(pair => pair.units));
            queue = queue.filter(task => !paired.has(task) || pairs.has(task));
        }
        const scheduled = [];
        const linked = new Set(queue.filter(row => row._hamburgerPass != null && pairs.has(row)));
        function reserve(task, start) {
            const lanes = task._recipe.resource === "IH" ? ih : free;
            const lane = lanes.indexOf(Math.min(...lanes));
            const finish = start + task._recipe.durationSeconds;
            lanes[lane] = finish;
            const event = { lane: lane + 1, startSeconds: start, finishSeconds: finish };
            if (task._recipe.needsSauceIH) {
                const burner = ih.indexOf(Math.min(...ih));
                ih[burner] = start + task._recipe.sauceSeconds;
                event.ihLane = burner + 1;
            }
            if (!task.stationEvents.length) {
                task.scheduleStartSeconds = start;
                task.batchNumber = scheduled.length + 1;
                scheduled.push(task);
            }
            task.stationEvents.push(event);
            task.scheduleFinishSeconds = finish;
        }
        while (queue.length) {
            const ready = Math.min(...free);
            const ihReady = ih ? Math.min(...ih) : 0;
            const secondBasket = pairs.size ? [...free].sort((a, b) => a - b)[1] : 0;
            const secondBurner = pairs.size ? [...ih].sort((a, b) => a - b)[1] : 0;
            const pairStart = pair => Math.max(secondBasket, ...pair.units.map(unit => unit._desiredStartSeconds),
                pair.sauces === 2 ? secondBurner : pair.sauces === 1 ? ihReady : 0);
            const anchor = linked.values().next().value;
            const target = anchor ? pairStart(pairs.get(anchor)) : Infinity;
            const spareBaskets = anchor ? free.filter(t => t <= target).length - 2 : 0;
            const spareBurners = anchor ? ih.filter(t => t <= target).length - pairs.get(anchor).sauces : 0;
            let next = 0, start = Infinity;
            for (let i = 0; i < queue.length && queue[i]._desiredStartSeconds <= start; i++) {
                const a = queue[i], b = queue[next];
                const recipe = a._recipe;
                let time = Math.max(a._desiredStartSeconds, recipe.resource === "IH" ? ihReady : ready,
                    recipe.needsSauceIH ? ihReady : 0);
                const pair = pairs.get(a);
                if (pair) time = pairStart(pair);
                // 2周目までに空く設備と、同時投入に使わない余剰枠は他の注文に使える。
                if (anchor && a !== anchor) {
                    const baskets = recipe.resource === "IH" ? 0 : pair ? 2 : 1;
                    const burners = recipe.resource === "IH" ? 1 : pair?.sauces ?? Number(recipe.needsSauceIH);
                    const ihDuration = recipe.resource === "IH" ? recipe.durationSeconds : recipe.sauceSeconds;
                    if (baskets > spareBaskets && time + recipe.durationSeconds > target) continue;
                    if (burners > spareBurners && time + ihDuration > target) continue;
                }
                if (time < start) {
                    next = i;
                    start = time;
                } else if (time === start && settings.packingOrder) {
                    const overdue = Number(b._slackSeconds < 0) - Number(a._slackSeconds < 0);
                    const duration = recipe.durationSeconds - b._recipe.durationSeconds;
                    if ((overdue || duration || priorityCompare(a, b)) < 0) next = i;
                }
            }
            const task = queue[next];
            const pair = pairs.get(task);
            if (pair) {
                for (const unit of pair.units) {
                    unit._pairedStartSeconds = start;
                    reserve(unit, start);
                }
                linked.delete(task);
                pairs.delete(task);
            } else {
                reserve(task, start);
            }
            if (task.stationEvents.length >= Math.max(1, Number(task.qty) || 1)) queue.splice(next, 1);
        }
        return scheduled;
    }

    function chainPassRecipe(recipe, resource, durationSeconds) {
        return {
            ...recipe,
            resource,
            durationSeconds,
            passes: 1,
            passOffsets: undefined,
            passResources: undefined,
            passTrayUnits: undefined,
            trayUnits: 1
        };
    }

    // 焼成チキンは下段6分の直後に上段3分へ移す。上段枠が詰まる場合は
    // 下段の開始を遅らせ、オーブン間で待たせない投入時刻を反復して探す。
    function scheduleOvenChain(chainTasks, lowerTasks, upperTasks, settings) {
        const units = chainTasks.flatMap(task => {
            const quantity = Math.max(1, Math.ceil(Number(task.qty) || 1));
            return Array.from({ length: quantity }, (_, unitIndex) => ({
                original: task,
                unitIndex,
                desiredStartSeconds: task._desiredStartSeconds,
                key: `${task._inputIndex}:${unitIndex}`
            }));
        });
        let lowerScheduled = [];
        let upperScheduled = [];
        let lowerByKey = new Map();
        let upperByKey = new Map();

        for (let iteration = 0; iteration < 64; iteration += 1) {
            const lowerChainTasks = units.map(unit => ({
                ...unit.original,
                qty: 1,
                _inputIndex: `chain-lower:${unit.key}`,
                _chainKey: unit.key,
                _chainUnitIndex: unit.unitIndex,
                _desiredStartSeconds: unit.desiredStartSeconds,
                _recipe: chainPassRecipe(unit.original._recipe, "OVEN_LOWER", 360)
            }));
            lowerScheduled = scheduleOven(
                [...lowerTasks, ...lowerChainTasks],
                "OVEN_LOWER",
                settings.lowerFeedSeconds,
                settings
            );
            lowerByKey = new Map(lowerScheduled
                .filter(task => task._chainKey)
                .map(task => [task._chainKey, task]));

            const upperChainTasks = units.map(unit => {
                const lower = lowerByKey.get(unit.key);
                return {
                    ...unit.original,
                    qty: 1,
                    _inputIndex: `chain-upper:${unit.key}`,
                    _chainKey: unit.key,
                    _chainUnitIndex: unit.unitIndex,
                    _desiredStartSeconds: lower.scheduleStartSeconds + 360,
                    _recipe: chainPassRecipe(unit.original._recipe, "OVEN_UPPER", 180)
                };
            });
            upperScheduled = scheduleOven(
                [...upperTasks, ...upperChainTasks],
                "OVEN_UPPER",
                settings.upperFeedSeconds,
                settings
            );
            upperByKey = new Map(upperScheduled
                .filter(task => task._chainKey)
                .map(task => [task._chainKey, task]));

            let shifted = false;
            for (const unit of units) {
                const lower = lowerByKey.get(unit.key);
                const upper = upperByKey.get(unit.key);
                const transferDelay = upper.scheduleStartSeconds - (lower.scheduleStartSeconds + 360);
                if (transferDelay > 1e-9) {
                    unit.desiredStartSeconds += transferDelay;
                    shifted = true;
                }
            }
            if (!shifted) break;
            if (iteration === 63) {
                throw new Error("焼成チキンの下段・上段連続枠を確保できませんでした");
            }
        }

        const scheduledChain = chainTasks.map(original => {
            const originalUnits = units.filter(unit => unit.original === original);
            const events = originalUnits.flatMap(unit => {
                const lower = lowerByKey.get(unit.key);
                const upper = upperByKey.get(unit.key);
                return [
                    {
                        startSeconds: lower.scheduleStartSeconds,
                        pass: 1,
                        unit: unit.unitIndex + 1,
                        trayUnits: 1,
                        lane: lower.lane,
                        resource: "OVEN_LOWER"
                    },
                    {
                        startSeconds: upper.scheduleStartSeconds,
                        pass: 2,
                        unit: unit.unitIndex + 1,
                        trayUnits: 1,
                        lane: upper.lane,
                        resource: "OVEN_UPPER"
                    }
                ];
            }).sort((a, b) => a.startSeconds - b.startSeconds || a.pass - b.pass || a.unit - b.unit);
            const lowerStarts = events.filter(event => event.resource === "OVEN_LOWER")
                .map(event => event.startSeconds);
            const upperStarts = events.filter(event => event.resource === "OVEN_UPPER")
                .map(event => event.startSeconds);
            return {
                ...original,
                scheduleStartSeconds: Math.min(...lowerStarts),
                scheduleFinishSeconds: Math.max(...upperStarts) + 180,
                ovenPassStartSeconds: events.map(event => event.startSeconds),
                ovenPassLanes: events.map(event => event.lane),
                ovenFeedEvents: events,
                lane: originalUnits.length === 1 ? events[0].lane : "複数",
                batchNumber: lowerByKey.get(originalUnits[0].key).batchNumber
            };
        });

        return {
            lower: lowerScheduled.filter(task => !task._chainKey),
            upper: upperScheduled.filter(task => !task._chainKey),
            chain: scheduledChain
        };
    }

    function scheduleResources(tasks, settings) {
        const byResource = new Map();
        for (const task of tasks) {
            // 加熱ソースが使うIHと単品のIH調理は、同じキューで枠を割り当てる。
            const key = task._recipe.resource === "IH" ? "PASTA" : task._recipe.resource;
            if (!byResource.has(key)) byResource.set(key, []);
            byResource.get(key).push(task);
        }

        const scheduled = [];
        const chainTasks = byResource.get("OVEN_CHAIN") || [];
        if (chainTasks.length) {
            const oven = scheduleOvenChain(
                chainTasks,
                byResource.get("OVEN_LOWER") || [],
                byResource.get("OVEN_UPPER") || [],
                settings
            );
            scheduled.push(...oven.lower, ...oven.upper, ...oven.chain);
            byResource.delete("OVEN_CHAIN");
            byResource.delete("OVEN_LOWER");
            byResource.delete("OVEN_UPPER");
        }
        for (const [resource, resourceTasks] of byResource) {
            if (resource === "OVEN_UPPER") {
                scheduled.push(...scheduleOven(resourceTasks, resource, settings.upperFeedSeconds, settings));
            } else if (resource === "OVEN_LOWER") {
                scheduled.push(...scheduleOven(resourceTasks, resource, settings.lowerFeedSeconds, settings));
            } else if (resource !== "PASTA") {
                scheduled.push(...scheduleOther(resourceTasks, resource, settings));
            }
        }
        // 麺はオーブンの実際の2周目が確定してから割り付ける。
        if (byResource.has("PASTA")) {
            scheduled.push(...scheduleOther(byResource.get("PASTA"), "PASTA", settings, scheduled));
        }
        return scheduled;
    }

    function synchronizationSpread(scheduled) {
        const resourceFinishByEpisode = new Map();
        for (const task of scheduled) {
            if (task._earlySnack) continue;
            if (!resourceFinishByEpisode.has(task._episode)) {
                resourceFinishByEpisode.set(task._episode, { table: task._table, resources: new Map() });
            }
            const byResource = resourceFinishByEpisode.get(task._episode).resources;
            byResource.set(
                task._recipe.resource,
                Math.max(byResource.get(task._recipe.resource) || 0, task.scheduleFinishSeconds)
            );
        }

        const byTable = {};
        const byEpisode = {};
        const shape = [];
        const absoluteShape = [];
        let maximum = 0;
        for (const [episode, group] of [...resourceFinishByEpisode]
            .sort(([a], [b]) => stableCompare(a, b))) {
            const { table, resources: byResource } = group;
            const finishes = [...byResource.values()];
            const spread = finishes.length > 1 ? Math.max(...finishes) - Math.min(...finishes) : 0;
            byEpisode[episode] = spread;
            byTable[table] = Math.max(byTable[table] || 0, spread);
            maximum = Math.max(maximum, spread);
            const tableMaximum = Math.max(...finishes);
            shape.push([
                episode,
                [...byResource]
                    .sort(([a], [b]) => stableCompare(a, b))
                    .map(([resource, finish]) => [resource, finish - tableMaximum])
            ]);
            absoluteShape.push([
                episode,
                [...byResource].sort(([a], [b]) => stableCompare(a, b))
            ]);
        }
        return {
            maximum,
            byTable,
            byEpisode,
            signature: JSON.stringify(shape),
            absoluteSignature: JSON.stringify(absoluteShape)
        };
    }

    // 実際の設備枠で遅れた工程を再配置し、同一伝票内の完成差の70%を詰める。
    function synchronizeEpisodes(tasks, settings) {
        const requestedLimit = Number(settings.maxSyncIterations);
        const maximumIterations = Number.isInteger(requestedLimit) && requestedLimit > 0 ?
            Math.min(64, requestedLimit) : 64;
        let scheduled = [];
        let iterations = 0;
        let previousActualStartByInput = new Map();
        const toleranceValue = Number(settings.syncToleranceSeconds);
        const syncToleranceSeconds = Number.isFinite(toleranceValue) ?
            Math.max(0, toleranceValue) :
            Math.floor(Math.max(settings.upperFeedSeconds, settings.lowerFeedSeconds) / 2);
        const largeBacklogThreshold = Math.max(1, Number(settings.largeBacklogThreshold) || 30);
        const hasExternalFloor = Boolean(settings.resourceNotBeforeSeconds) ||
            (Array.isArray(settings.fixedReservations) && settings.fixedReservations.length > 0);
        const resourceDuration = new Map();
        for (const task of tasks) {
            const key = `${task._episode}\u0000${task._recipe.resource}`;
            resourceDuration.set(key, Math.max(resourceDuration.get(key) || 0, task._recipe.durationSeconds));
        }

        for (; iterations < maximumIterations; iterations += 1) {
            scheduled = scheduleResources(tasks, settings);
            const episodeTargets = new Map();
            const resourceTargets = new Map();
            const scheduledByInput = new Map();

            for (const task of scheduled) {
                scheduledByInput.set(task._inputIndex, task);
                episodeTargets.set(
                    task._episode,
                    Math.max(
                        episodeTargets.get(task._episode) || 0,
                        episodeTargetFinishSeconds(settings, task),
                        task.scheduleFinishSeconds
                    )
                );
                const groupKey = `${task._episode}\u0000${task._recipe.resource}`;
                resourceTargets.set(
                    groupKey,
                    Math.max(resourceTargets.get(groupKey) || 0, task.scheduleFinishSeconds)
                );
            }

            const spread = synchronizationSpread(scheduled);
            const starterFinishByEpisode = new Map();
            for (const task of tasks) {
                const lockedFinish = lockedStarterFinishSeconds(settings, task);
                if (lockedFinish <= 0) continue;
                starterFinishByEpisode.set(
                    task._episode,
                    Math.max(starterFinishByEpisode.get(task._episode) || 0, lockedFinish)
                );
            }
            for (const task of scheduled) {
                if (!LOWER_STARTER_CODES.has(normalizeCode(task))) continue;
                starterFinishByEpisode.set(
                    task._episode,
                    Math.max(starterFinishByEpisode.get(task._episode) || 0, task.scheduleFinishSeconds)
                );
            }
            const courseStartFloor = task => {
                if (task._parallelPizza || !PIZZA_CODES.has(normalizeCode(task))) return 0;
                const starterFinish = starterFinishByEpisode.get(task._episode) || 0;
                if (starterFinish <= 0) return 0;
                return Math.max(
                    0,
                    starterFinish + settings.starterBeforePizzaGapSeconds - task._recipe.durationSeconds
                );
            };
            const requiredShift = task => {
                if (task._earlySnack) return 0;
                if (task._desiredStartSeconds >= task._maxSynchronizationStartSeconds - 1e-9) return 0;
                const groupKey = `${task._episode}\u0000${task._recipe.resource}`;
                const allowedLead = (1 - task._episodeSyncAlignment) *
                    (task._episodeCriticalSeconds - resourceDuration.get(groupKey));
                return (episodeTargets.get(task._episode) || 0) - allowedLead -
                    (resourceTargets.get(groupKey) || 0);
            };
            const maximumRequiredShift = Math.max(0, ...tasks.map(requiredShift));
            const maximumCourseShift = Math.max(
                0,
                ...tasks.map(task => courseStartFloor(task) - task._desiredStartSeconds)
            );
            if (tasks.length >= largeBacklogThreshold &&
                maximumCourseShift <= 1e-9 &&
                maximumRequiredShift > 0 && maximumRequiredShift <= syncToleranceSeconds) {
                return {
                    scheduled,
                    iterations: iterations + 1,
                    iterationLimit: maximumIterations,
                    converged: false,
                    stopReason: "within-feed-tolerance",
                    spread,
                    syncToleranceSeconds
                };
            }

            let changed = false;
            for (const task of tasks) {
                const minimumCourseStart = courseStartFloor(task);
                if (minimumCourseStart > task._desiredStartSeconds + 1e-9) {
                    // コース順は同期待機上限より強い制約。前菜の完成後にピザを完成させる。
                    task._desiredStartSeconds = minimumCourseStart;
                    task._courseNotBeforeSeconds = minimumCourseStart;
                    changed = true;
                }
                const difference = requiredShift(task);
                if (difference > 1e-9) {
                    const actualStartSeconds = scheduledByInput.get(task._inputIndex)
                        ?.scheduleStartSeconds ?? task._desiredStartSeconds;
                    const actualDidNotMove = sameTime(
                        previousActualStartByInput.get(task._inputIndex),
                        actualStartSeconds
                    );
                    task._desiredStartSeconds = Math.min(
                        task._maxSynchronizationStartSeconds,
                        task._desiredStartSeconds + difference
                    );
                    if (actualDidNotMove && hasExternalFloor) {
                        // The wish is below a not-before/fixed-reservation floor.
                        // Jump from the actual feasible start after one observed
                        // plateau instead of inching forward for up to 43 loops.
                        task._desiredStartSeconds = Math.min(
                            task._maxSynchronizationStartSeconds,
                            Math.max(task._desiredStartSeconds, actualStartSeconds + difference)
                        );
                    }
                    changed = true;
                }
            }
            previousActualStartByInput = new Map(
                [...scheduledByInput].map(([inputIndex, task]) => [inputIndex, task.scheduleStartSeconds])
            );

            if (!changed) {
                return {
                    scheduled,
                    iterations: iterations + 1,
                    iterationLimit: maximumIterations,
                    converged: true,
                    stopReason: "converged",
                    spread,
                    syncToleranceSeconds
                };
            }
        }

        // Apply the final desired starts when a heavily interlocked backlog hits
        // the iteration cap. This keeps runtime bounded and output self-consistent.
        scheduled = scheduleResources(tasks, settings);
        return {
            scheduled,
            iterations: iterations + 1,
            iterationLimit: maximumIterations,
            converged: false,
            stopReason: "iteration-limit",
            spread: synchronizationSpread(scheduled),
            syncToleranceSeconds
        };
    }

    function completionBoundsByEpisode(scheduled) {
        const bounds = new Map();
        for (const task of scheduled) {
            const current = bounds.get(task._episode) || { first: Infinity, last: 0 };
            current.first = Math.min(current.first, task.scheduleStartSeconds + task._recipe.durationSeconds);
            current.last = Math.max(current.last, task.scheduleFinishSeconds);
            bounds.set(task._episode, current);
        }
        return bounds;
    }

    // 1明細5皿の場合も、最後の皿の完成時刻を5回足さない。2周目は同じ皿なので除外。
    function dishFinishSeconds(item) {
        if (item.ovenFeedEvents?.length) {
            return item.ovenFeedEvents.filter(event => event.pass === 1)
                .map(event => event.startSeconds + item.recipe.durationSeconds);
        }
        if (item.stationEvents?.length) return item.stationEvents.map(event => event.finishSeconds);
        return Array(Math.max(1, Math.ceil(Number(item.qty) || 1))).fill(item.scheduleFinishSeconds);
    }

    function planWaitMetrics(plan, nowMs) {
        const first = Object.values(plan.firstDishSecondsByOrder);
        const last = Object.values(plan.lastDishSecondsByOrder).sort((a, b) => a - b);
        const mean = values => values.reduce((sum, value) => sum + value, 0) / values.length;
        let sum = 0, count = 0, finish = 0;
        for (const item of plan.items) {
            const age = Math.max(0, (nowMs - (Number(item.createdAtMs) || nowMs)) / 1000);
            for (const seconds of dishFinishSeconds(item)) {
                sum += age + seconds;
                count++;
                finish = Math.max(finish, seconds);
            }
        }
        return {
            finish, dish: sum / count,
            first: mean(first),
            last: mean(last),
            lateFirst: first.filter(t => t > plan.assumptions.firstBiteTargetMinutes * 60).length,
            lateLast: last.filter(t => t > plan.assumptions.targetWaitMinutes * 60).length,
            p95: last[Math.ceil(last.length * 0.95) - 1],
            worst: last[last.length - 1]
        };
    }

    // 通常は各皿を遅らせずに空き枠を詰める。前菜を先行させる候補では上下段をセットで再計算する。
    // 二段をまたぐ焼成は既存の連続枠をそのまま使う。
    function closeGaps(context, { pizzaEpisodes, oneSlot, pairedSlots, twoPassFirst } = {}) {
        const { synchronized, settings } = context;
        const rows = synchronized.scheduled.map(task => ({
            ...task, _desiredStartSeconds: Math.max(task._waveLaunchSeconds, Number(task.notBeforeSeconds) || 0)
        }));
        const work = [];
        const available = new Map();
        function lanes(resource) {
            if (!available.has(resource)) available.set(resource, stationAvailability(settings, resource));
            return available.get(resource);
        }
        const alignPasta = rows.some(row => row._hamburgerPass != null);
        const pastaAndIH = row => ["PASTA", "IH"].includes(row._recipe.resource);
        for (const row of rows) {
            const resource = row._recipe.resource;
            if (resource.startsWith("OVEN_")) continue;
            if (alignPasta && pastaAndIH(row)) continue;
            if (!row.stationEvents) {
                row.scheduleStartSeconds = Math.max(row._desiredStartSeconds, resourceNotBeforeSeconds(settings, resource));
                row.scheduleFinishSeconds = row.scheduleStartSeconds + row._recipe.durationSeconds;
                continue;
            }
            row.stationEvents = row.stationEvents.map(event => ({ ...event }));
            for (const event of row.stationEvents) work.push({ event, row });
            row.scheduleStartSeconds = Infinity;
            row.scheduleFinishSeconds = 0;
        }
        // 片方のレーンだけを詰めると、もう片方の予約を追い越すため、元の時刻順に両方を更新する。
        work.sort((a, b) => a.event.startSeconds - b.event.startSeconds);
        for (const { event, row } of work) {
            const free = lanes(row._recipe.resource);
            const ih = event.ihLane ? lanes("IH") : null;
            // 空き枠を詰める候補でも、同時提供の片方だけを前倒ししない。
            event.startSeconds = Math.max(row._pairedStartSeconds ?? row._desiredStartSeconds, free[event.lane - 1],
                ih ? ih[event.ihLane - 1] : 0);
            event.finishSeconds = event.startSeconds + row._recipe.durationSeconds;
            free[event.lane - 1] = event.finishSeconds;
            if (ih) ih[event.ihLane - 1] = event.startSeconds + row._recipe.sauceSeconds;
            row.scheduleStartSeconds = Math.min(row.scheduleStartSeconds, event.startSeconds);
            row.scheduleFinishSeconds = Math.max(row.scheduleFinishSeconds, event.finishSeconds);
        }

        if (!rows.some(row => row._recipe.resource === "OVEN_CHAIN")) {
            const starters = new Map();
            for (const resource of ["OVEN_LOWER", "OVEN_UPPER"]) {
                const group = rows.filter(row => row._recipe.resource === resource);
                if (!group.length) continue;
                const lower = resource === "OVEN_LOWER";
                const pitch = lower ? settings.lowerFeedSeconds : settings.upperFeedSeconds;
                const previous = new Map();
                for (const row of group) {
                    const paired = lower && pizzaEpisodes?.has(row._episode) && LOWER_STARTER_CODES.has(normalizeCode(row));
                    const urgent = (paired && !oneSlot) || (!lower && twoPassFirst && row._recipe.passes === 2);
                    const reorder = lower ? pizzaEpisodes : twoPassFirst;
                    row._feedRank = !reorder || row._slackSeconds < 0 ? 0 : urgent ? 1 : 2;
                    // 順番の比較キーだけを1枠前にする。実際の時刻は予約・準備を含めて改めて決める。
                    row._previousStarts = row.ovenFeedEvents.filter(e => e.pass === 1).map(e => e.startSeconds);
                    row._advanceSeconds = row._previousStarts.map(start =>
                        (paired && oneSlot) || (lower && pairedSlots?.has(start)) ? pitch : 0);
                    previous.set(row._inputIndex, row);
                    if (!row._parallelPizza && PIZZA_CODES.has(normalizeCode(row))) {
                        const firstCourse = Math.max(lockedStarterFinishSeconds(settings, row),
                            starters.get(row._episode) || 0);
                        row._courseNotBeforeSeconds = firstCourse > 0 ? Math.max(0,
                            firstCourse + settings.starterBeforePizzaGapSeconds - row._recipe.durationSeconds) : 0;
                        row._desiredStartSeconds = Math.max(row._desiredStartSeconds, row._courseNotBeforeSeconds);
                    }
                }
                const packed = scheduleOven(group, resource, pitch, { ...settings, packingOrder: "stable" });
                if (pizzaEpisodes || (!lower && twoPassFirst) || packed.every(row => row.ovenFeedEvents.every(e => e.pass !== 1 ||
                    e.startSeconds <= row._previousStarts[e.unit - 1]))) {
                    for (const row of packed) Object.assign(previous.get(row._inputIndex), row);
                }
                for (const row of group) {
                    if (LOWER_STARTER_CODES.has(normalizeCode(row))) {
                        starters.set(row._episode, Math.max(starters.get(row._episode) || 0, row.scheduleFinishSeconds));
                    }
                }
            }
        }
        if (alignPasta) {
            // 詰め直しでハンバーグの時刻が動いたら、共有IHを含めて予約し直す。
            const replanned = scheduleOther(rows.filter(pastaAndIH), "PASTA", settings, rows);
            const byIndex = new Map(replanned.map(row => [row._inputIndex, row]));
            for (const row of rows) {
                if (pastaAndIH(row)) Object.assign(row, byIndex.get(row._inputIndex));
            }
        }
        return { ...context, evaluatedTransitions: rows.length, synchronized: {
            ...synchronized, scheduled: rows, spread: synchronizationSpread(rows)
        }};
    }

    // 同じ伝票のドリアを先に投入し、次の秒からわかめサラダを盛り付ける。
    // 下段が混んでいる場合や、後続の盛り付け枠を押し出す場合は待たせない。
    function startWakameAfterDoria({ synchronized, settings }) {
        const rows = synchronized.scheduled;
        const cold = rows.filter(row => row._recipe.resource === "COLD_PREP");
        let changed = false;
        for (const salad of cold) {
            if (normalizeCode(salad) !== "1205" || salad.orderId == null || Number(salad.qty) > 1) continue;
            const doria = rows.find(row => row._episode === salad._episode && normalizeCode(row) === "2101");
            if (!doria || doria.scheduleStartSeconds > doria._waveLaunchSeconds) continue;
            const start = doria.scheduleStartSeconds + 1;
            const finish = start + salad._recipe.durationSeconds;
            if (start <= salad.scheduleStartSeconds || start - salad.scheduleStartSeconds > settings.maxSynchronizationHoldSeconds ||
                finish > doria.scheduleFinishSeconds) continue;
            const event = salad.stationEvents?.[0];
            if (event) {
                if (cold.some(other => other !== salad && other.stationEvents?.some(next =>
                    next.lane === event.lane && next.startSeconds < finish && next.finishSeconds > start))) continue;
                salad.stationEvents = [{ ...event, startSeconds: start, finishSeconds: finish }];
            }
            salad.scheduleStartSeconds = start;
            salad.scheduleFinishSeconds = finish;
            changed = true;
        }
        if (changed) synchronized.spread = synchronizationSpread(rows);
        return changed;
    }

    // 従来の選択結果を基準にする。到着順はコース制約を持たないので比較専用。
    function selectAdaptive(items, options) {
        const nowMs = Number(options.nowMs) || Date.now();
        options = { ...options, nowMs };
        const arrivalBaseline = scheduleKitchenItems(items, {
            ...options, orderingStrategy: "arrival", priorityStrategy: "legacy"
        });
        const candidates = [
            { name: "training", options: { priorityStrategy: "legacy" } },
            ...(items.length <= 120 ? [
                { name: "training-short-0", options: { priorityStrategy: "short-ticket", shortTicketAgeWeight: 0,
                    syncAlignment: 0, starterSyncAlignment: 0, sideSyncAlignment: 0 } }
            ] : []),
            { name: "training-short-0.5", options: { priorityStrategy: "short-ticket", shortTicketAgeWeight: 0.5,
                syncAlignment: 0, starterSyncAlignment: 0, sideSyncAlignment: 0 } },
            ...(items.length <= 120 ? [
                { name: "training-short-1", options: { priorityStrategy: "short-ticket", shortTicketAgeWeight: 1,
                    syncAlignment: 0, starterSyncAlignment: 0, sideSyncAlignment: 0 } }
            ] : [])
        ].map(candidate => {
            const context = buildSchedule(items, { ...options, ...candidate.options });
            const plan = presentPlan(context);
            return { ...candidate, context, plan, metrics: planWaitMetrics(plan, nowMs) };
        });

        const baseline = planWaitMetrics(arrivalBaseline, nowMs);
        const firstBiteGuardSeconds = Math.max(
            baseline.first,
            (Number(options.firstBiteTargetMinutes) || DEFAULTS.firstBiteTargetMinutes) * 60 + 15
        );
        const feasible = candidates.filter(({ metrics }) =>
            metrics.last <= baseline.last + 1e-9 &&
            metrics.first <= firstBiteGuardSeconds &&
            metrics.p95 <= baseline.p95 + 60 &&
            metrics.worst <= baseline.worst + 120);
        feasible.sort((a, b) =>
            (a.metrics.last + 0.2 * a.metrics.first) -
                (b.metrics.last + 0.2 * b.metrics.first) ||
            a.metrics.first - b.metrics.first);
        const reference = feasible[0] || candidates[0];
        function tryPacking(name, changes) {
            const context = closeGaps(reference.context, changes);
            const plan = presentPlan(context);
            candidates.push({ name, context, plan, metrics: planWaitMetrics(plan, nowMs) });
        }
        tryPacking(reference.name + "-compact");
        // 同じ伝票のピザが前菜の完成を待つ場合は、原因になっている下段の投入を早める案も試す。
        const rows = reference.context.synchronized.scheduled;
        const pizzaEpisodes = new Set(rows.filter(row => row._courseNotBeforeSeconds > 0 &&
            PIZZA_CODES.has(normalizeCode(row))).map(row => row._episode));
        const pairedStarters = rows.filter(row => pizzaEpisodes.has(row._episode) &&
            LOWER_STARTER_CODES.has(normalizeCode(row)));
        const pairedWait = pairedStarters.some(row =>
            row.scheduleFinishSeconds > row._waveLaunchSeconds + row._recipe.durationSeconds);
        if (pairedWait) tryPacking("starter-pair", { pizzaEpisodes });

        // 上段が最後まで残るときだけ、他の伝票への影響が小さい局所的な入替も比較する。
        const upperLast = rows.some(row => row._recipe.resource === "OVEN_UPPER" &&
            row.scheduleFinishSeconds >= reference.metrics.finish - 0.001);
        if (upperLast) {
            const delayedSecondPass = rows.some(row => row._recipe.resource === "OVEN_UPPER" &&
                row._recipe.passes === 2 && row.scheduleStartSeconds > row._waveLaunchSeconds);
            if (pairedWait) {
                tryPacking("starter-one-slot", { pizzaEpisodes, oneSlot: true });
                const pairedSlots = new Set(pairedStarters.flatMap(row =>
                    row.ovenFeedEvents.filter(event => event.pass === 1).map(event => event.startSeconds)));
                tryPacking("starter-batch", { pizzaEpisodes, oneSlot: true, pairedSlots });
            }
            if (delayedSecondPass) {
                tryPacking("two-pass-first", { twoPassFirst: true });
                if (pairedWait) tryPacking("paired-two-pass", { pizzaEpisodes, oneSlot: true, twoPassFirst: true });
            }
        }
        // 2周目を先に予約し、すきまを埋める案。初回2枚と初回1枚が混在する時だけ両順を試す。
        const upperWidths = new Set(reference.plan.items
            .filter(item => item.recipe.resource === "OVEN_UPPER" && item.recipe.passes === 2)
            .map(item => item.recipe.trayUnits));
        for (const packingOrder of upperWidths.size > 1 ? ["wide", "narrow"] : ["wide"]) {
            const context = buildSchedule(items, {
                ...options, priorityStrategy: "short-ticket", shortTicketAgeWeight: 1,
                syncAlignment: 0, starterSyncAlignment: 0, sideSyncAlignment: 0,
                maxSynchronizationHoldSeconds: 0, packingOrder
            });
            const plan = presentPlan(context);
            candidates.push({ name: `fill-${packingOrder}`, context, plan, metrics: planWaitMetrics(plan, nowMs) });
        }

        // 全皿が揃うまでの残り時間と、注文からの待ち時間は別の指標。平均だけで長待ちを隠さない。
        const guards = ["finish", "dish", "last", "lateFirst", "lateLast", "p95", "worst"];
        const selected = [reference, ...candidates].filter(({ metrics: m }) =>
            guards.every(key => m[key] <= reference.metrics[key] + 1e-9) &&
            m.first <= Math.max(firstBiteGuardSeconds, reference.metrics.first)
        ).sort(({ metrics: a }, { metrics: b }) =>
            a.finish - b.finish || a.dish - b.dish || a.last - b.last ||
            a.lateFirst - b.lateFirst || a.first - b.first)[0];
        if (options.priorityStrategy === "hybrid" && startWakameAfterDoria(selected.context)) {
            selected.plan = presentPlan(selected.context);
            selected.metrics = planWaitMetrics(selected.plan, nowMs);
        }
        const plan = {
            ...selected.plan,
            evaluatedTransitions: arrivalBaseline.evaluatedTransitions + candidates.reduce((sum, candidate) =>
                sum + candidate.plan.evaluatedTransitions, 0),
            assumptions: {
                ...selected.plan.assumptions,
                planPolicy: `adaptive-${selected.name}`,
                adaptiveCandidates: candidates.length,
                adaptiveReference: reference.metrics,
                adaptiveSelected: selected.metrics,
                adaptiveMeanFirstSeconds: Math.round(selected.metrics.first),
                adaptiveMeanLastSeconds: Math.round(selected.metrics.last),
                adaptiveFirstBiteGuardSeconds: Math.round(firstBiteGuardSeconds)
            }
        };
        return { plan, context: selected.context };
    }

    // ほかの皿の予約は動かさず、ピザ1枚分だけ予約を外して上段の空きを探す。
    function fillPizzaGaps(context, order) {
        const { settings, synchronized } = context;
        const upper = "OVEN_UPPER";
        const scheduled = synchronized.scheduled.map(row => row._recipe.resource === upper ?
            { ...row, ovenFeedEvents: row.ovenFeedEvents.slice() } : row);
        const oven = scheduled.filter(row => row._recipe.resource === upper);
        const byIndex = new Map(oven.map(row => [row._inputIndex, row]));
        const fixed = [...(settings.fixedReservations || [])];
        for (const row of scheduled) {
            if (row._recipe.resource === "OVEN_CHAIN") fixed.push(...row.ovenFeedEvents);
        }
        let changed = false;
        for (const { index, unit, earliest, wave } of order) {
            const row = byIndex.get(index);
            const at = row.ovenFeedEvents.findIndex(event => event.unit === unit);
            const old = row.ovenFeedEvents[at];
            if (earliest >= old.startSeconds) continue;
            const reservations = fixed.slice();
            for (const other of oven) {
                for (const event of other.ovenFeedEvents) {
                    if (event !== old) reservations.push({ ...event, resource: upper });
                }
            }
            const slots = fixedReservations({ fixedReservations: reservations }, upper, settings.upperFeedSeconds);
            const start = earliestFeasibleStart(row, earliest, slots, settings.upperFeedSeconds);
            if (start >= old.startSeconds - 1e-9) continue;
            const { lanes } = reserveTaskPasses(row, start, slots);
            row.ovenFeedEvents[at] = { ...old, startSeconds: start, lane: lanes[0] };
            row._parallelPizza = true;
            row._courseNotBeforeSeconds = 0;
            row._workWaveRank = 0;
            row._waveLaunchSeconds = wave;
            row.scheduleStartSeconds = Math.min(row.scheduleStartSeconds, start);
            row.scheduleFinishSeconds = Math.max(...row.ovenFeedEvents.map(e => e.startSeconds)) +
                row._recipe.durationSeconds;
            changed = true;
        }
        if (!changed) return null;
        indexOvenBatches(oven);
        const next = { ...context, synchronized: {
            ...synchronized, scheduled, spread: synchronizationSpread(scheduled)
        }};
        return { context: next, plan: presentPlan(next) };
    }

    // 表示順や商品名でなく、元の明細位置と皿番号を対応させる。2周目は同じ皿。
    function finishByUnit(row) {
        if (row.ovenFeedEvents) {
            const finishes = [];
            for (const event of row.ovenFeedEvents) {
                if (event.pass === 1) finishes[event.unit - 1] = event.startSeconds + row._recipe.durationSeconds;
            }
            return finishes;
        }
        return row.stationEvents?.map(event => event.finishSeconds) ?? [row.scheduleFinishSeconds];
    }

    function scheduleHybrid(items, options) {
        const nowMs = Number(options.nowMs) || Date.now();
        const base = selectAdaptive(items, { ...options, nowMs });
        const { settings, synchronized: { scheduled } } = base.context;
        const firstStarter = new Map();
        for (const row of scheduled) {
            if (LOWER_STARTER_CODES.has(normalizeCode(row))) {
                firstStarter.set(row._episode, Math.min(firstStarter.get(row._episode) ?? Infinity, row.scheduleStartSeconds));
            }
        }
        for (const locked of settings.lockedOvenItems || []) {
            if (LOWER_STARTER_CODES.has(normalizeCode(locked))) firstStarter.set(episodeKey(locked), 0);
        }
        const pizzas = scheduled.filter(row => row.orderId != null && !row._parallelPizza &&
            PIZZA_CODES.has(normalizeCode(row)) && row._recipe.resource === "OVEN_UPPER" &&
            row._recipe.passes === 1 && row._recipe.trayUnits === 1 &&
            (firstStarter.has(row._episode) || lockedStarterFinishSeconds(settings, row) > 0))
            .sort((a, b) => a._inputIndex - b._inputIndex);
        if (!pizzas.length) return base.plan;

        const deadlines = new Map(scheduled.map(row => [row._inputIndex, finishByUnit(row)]));
        let best = base.plan, metrics = best.assumptions.adaptiveSelected, policy = "baseline";
        let evaluated = best.evaluatedTransitions;
        function consider(candidate, name) {
            if (!candidate) return;
            evaluated += candidate.plan.evaluatedTransitions;
            // 平均が改善しても、別卓や同一明細の1皿でも遅れる案は採用しない。
            for (const row of candidate.context.synchronized.scheduled) {
                const limit = deadlines.get(row._inputIndex);
                const times = finishByUnit(row);
                if (times.length !== limit.length || times.some((time, i) => time > limit[i] + 1e-9)) return;
            }
            const next = planWaitMetrics(candidate.plan, nowMs);
            const diff = next.dish - metrics.dish || next.last - metrics.last || next.first - metrics.first;
            if (diff >= 0) return;
            best = candidate.plan;
            metrics = next;
            policy = name;
        }

        const indexes = pizzas.map(row => row._inputIndex);
        const parallel = selected => selectAdaptive(items, {
            ...options, nowMs, _parallelPizzaIndexes: new Set(selected)
        });
        const full = parallel(indexes);
        const waves = new Map(full.context.synchronized.scheduled.map(r => [r._inputIndex, r._waveLaunchSeconds]));
        const units = pizzas.flatMap(row => {
            const index = row._inputIndex;
            const wave = waves.get(index);
            const earliest = Math.max(wave, row._preparationLeadSeconds, Number(row.notBeforeSeconds) || 0,
                resourceNotBeforeSeconds(settings, "OVEN_UPPER"), firstStarter.get(row._episode) || 0);
            return row.ovenFeedEvents.map(event => ({ index, unit: event.unit, earliest, wave }));
        });
        // 少数なら全順列と部分並行案を比較。混雑時は正順・逆順と全体並行に絞る。
        function tryOrders(prefix, rest) {
            if (!rest.length) consider(fillPizzaGaps(base.context, prefix), "gaps");
            for (const unit of rest) tryOrders([...prefix, unit], rest.filter(other => other !== unit));
        }
        if (units.length <= 3) tryOrders([], units);
        else {
            consider(fillPizzaGaps(base.context, units), "gaps");
            consider(fillPizzaGaps(base.context, units.slice().reverse()), "gaps");
        }
        consider(full, "parallel");
        if (indexes.length <= 3) {
            for (let mask = 1; mask < (1 << indexes.length) - 1; mask++) {
                consider(parallel(indexes.filter((_, i) => mask & (1 << i))), "partial");
            }
        }
        return {
            ...best, evaluatedTransitions: evaluated,
            assumptions: {
                ...base.plan.assumptions, ...best.assumptions, planPolicy: "hybrid-" + policy,
                hybridBaseline: base.plan.assumptions.adaptiveSelected,
                adaptiveSelected: metrics, adaptiveMeanFirstSeconds: Math.round(metrics.first),
                adaptiveMeanLastSeconds: Math.round(metrics.last)
            }
        };
    }

    // 整理済みの明細は未投入でも確定。前のブロックの最終着手までに次の準備は進められる。
    function preparePlanBlock(items, existing, nowMs) {
        const pendingIds = new Set(items.map(item => String(item.itemId)));
        const locked = existing.filter(item => pendingIds.has(String(item.itemId)));
        const lockedIds = new Set(locked.map(item => String(item.itemId)));
        const schedulable = items.filter(item => !lockedIds.has(String(item.itemId)));
        let lastStart = nowMs;
        let planBlock = 1;
        for (const item of locked) {
            planBlock = Math.max(planBlock, (item.planBlock ?? 1) + 1);
            lastStart = Math.max(lastStart, Number(item.scheduledStartAtMs) || 0);
            // 複数皿の初回投入はすべて数える。2周目は設備だけを予約し、他の作業は止めない。
            for (const event of item.ovenFeedEvents || []) {
                if (event.pass === 1) lastStart = Math.max(lastStart, Number(event.scheduledAtMs) || 0);
            }
            for (const event of item.stationEvents || []) {
                lastStart = Math.max(lastStart, Number(event.scheduledAtMs) || 0);
            }
        }
        // 各皿を同じ時刻に丸めると、準備や着手の間隔が消えるため計算の起点だけをずらす。
        let baseAtMs = nowMs;
        if (lastStart > nowMs && schedulable.length) {
            const lead = Math.min(...schedulable.map(item => preparationLeadSeconds(item, resolveRecipe(item))));
            baseAtMs = Math.max(nowMs, lastStart - lead * 1000);
        }
        return { locked, schedulable, planBlock, baseAtMs };
    }

    // 外部へ公開する計算入口。入力から作業予定と前提条件を返し、DBの注文や実際の調理状態は変更しない。
    function scheduleKitchenItems(items, options = {}) {
        if (!Array.isArray(items) || items.length === 0) {
            return {
                items: [],
                exact: true,
                score: 0,
                evaluatedTransitions: 0,
                model: "resource-slot-v8",
                firstDishSecondsByOrder: {},
                lastDishSecondsByOrder: {},
                syncSpreadSeconds: 0,
                syncSpreadByTable: {},
                syncSpreadByOrder: {},
                assumptions: {
                    ...DEFAULTS,
                    ...options,
                    planPolicy: "aligned",
                    episodePriorityPolicy: "due-slack-then-oldest-episode",
                    syncConverged: true,
                    syncIterations: 0,
                    syncIterationLimit: 0,
                    syncStopReason: "converged",
                    hasUntimedManualSteps: false
                }
            };
        }

        if (options.orderingStrategy !== "arrival") {
            if (options.priorityStrategy === "hybrid") return scheduleHybrid(items, options);
            if (options.priorityStrategy === "adaptive") return selectAdaptive(items, options).plan;
        }

        return presentPlan(buildSchedule(items, options));
    }

    function buildSchedule(items, options) {
        const settings = { ...DEFAULTS, ...options };
        settings.firstBiteTargetMinutes = Number.isFinite(Number(settings.firstBiteTargetMinutes)) ?
            Math.max(1, Number(settings.firstBiteTargetMinutes)) : DEFAULTS.firstBiteTargetMinutes;
        settings.syncAlignment = Number.isFinite(Number(settings.syncAlignment)) ?
            Math.max(0, Math.min(1, Number(settings.syncAlignment))) : DEFAULTS.syncAlignment;
        settings.starterSyncAlignment = Number.isFinite(Number(settings.starterSyncAlignment)) ?
            Math.max(0, Math.min(1, Number(settings.starterSyncAlignment))) : DEFAULTS.starterSyncAlignment;
        settings.sideSyncAlignment = Number.isFinite(Number(settings.sideSyncAlignment)) ?
            Math.max(0, Math.min(1, Number(settings.sideSyncAlignment))) : DEFAULTS.sideSyncAlignment;
        settings.maxSynchronizationHoldSeconds = Number.isFinite(Number(settings.maxSynchronizationHoldSeconds)) ?
            Math.max(0, Math.min(60, Number(settings.maxSynchronizationHoldSeconds))) :
            DEFAULTS.maxSynchronizationHoldSeconds;
        settings.orderingStrategy = settings.orderingStrategy === "arrival" ? "arrival" : "optimized";
        settings.stationCapacity = {
            PASTA: STATION_CAPACITY.PASTA, IH: STATION_CAPACITY.IH, ...settings.stationCapacity
        };
        for (const name of ["PASTA", "IH"]) {
            const value = settings.stationCapacity[name];
            if (!Number.isInteger(value) || value < 1 || value > 99) {
                throw new RangeError(name + " の設備数は1〜99の整数で指定してください");
            }
        }
        settings.priorityStrategy = settings.priorityStrategy === "short-ticket" ? "short-ticket" : "legacy";
        settings.shortTicketAgeWeight = Number.isFinite(Number(settings.shortTicketAgeWeight)) ?
            Math.max(0, Math.min(2, Number(settings.shortTicketAgeWeight))) : 0;
        settings.workGroupMinTickets = Math.max(1, Math.floor(Number(settings.workGroupMinTickets) || 3));
        settings.workGroupMaxTickets = Math.max(
            settings.workGroupMinTickets,
            Math.floor(Number(settings.workGroupMaxTickets) || 5)
        );
        settings.workWaveGapSeconds = Number.isFinite(Number(settings.workWaveGapSeconds)) ?
            Math.max(0, Math.min(30, Number(settings.workWaveGapSeconds))) : DEFAULTS.workWaveGapSeconds;
        settings.starterBeforePizzaGapSeconds = Number.isFinite(Number(settings.starterBeforePizzaGapSeconds)) ?
            Math.max(0, Math.min(300, Number(settings.starterBeforePizzaGapSeconds))) :
            DEFAULTS.starterBeforePizzaGapSeconds;
        const nowMs = Number(options.nowMs) || Date.now();
        const tasks = prepare(items, nowMs, settings);
        let synchronized;
        let evaluatedTransitions;
        let planPolicy;
        if (settings.orderingStrategy === "arrival") {
            for (const task of tasks) {
                task._desiredStartSeconds = Math.max(task._prepLeadSeconds, Number(task.notBeforeSeconds) || 0);
                task._earlySnack = false;
            }
            const scheduled = scheduleResources(tasks, settings);
            synchronized = {
                scheduled, iterations: 1, iterationLimit: 1, converged: true,
                stopReason: "not-applicable", spread: synchronizationSpread(scheduled),
                syncToleranceSeconds: 0
            };
            evaluatedTransitions = tasks.length;
            planPolicy = "arrival";
        } else {
            synchronized = synchronizeEpisodes(tasks, settings);
            evaluatedTransitions = tasks.length * synchronized.iterations;
            planPolicy = "aligned";
        }
        // 先出し案は、どの伝票の初品・全品完了も遅くしない場合だけ採用する。
        if (settings.orderingStrategy !== "arrival" && tasks.some(task => task._earlySnack) &&
            settings.starterSyncAlignment < settings.syncAlignment &&
            options.starterSyncAlignment === undefined && options.sideSyncAlignment === undefined) {
            const alignedSettings = {
                ...settings,
                starterSyncAlignment: settings.syncAlignment,
                sideSyncAlignment: settings.syncAlignment
            };
            const alignedTasks = prepare(items, nowMs, alignedSettings);
            const aligned = synchronizeEpisodes(alignedTasks, alignedSettings);
            evaluatedTransitions += alignedTasks.length * aligned.iterations;
            const fastBounds = completionBoundsByEpisode(synchronized.scheduled);
            const alignedBounds = completionBoundsByEpisode(aligned.scheduled);
            let improves = false;
            const noRegression = synchronized.converged && [...alignedBounds].every(([episode, prior]) => {
                const fast = fastBounds.get(episode);
                if (!fast || fast.first > prior.first + 1e-9 || fast.last > prior.last + 1e-9) return false;
                if (fast.first < prior.first - 1e-9 || fast.last < prior.last - 1e-9) improves = true;
                return true;
            });
            if (noRegression && improves) planPolicy = "fast-starter";
            else synchronized = aligned;
        }
        return { items, settings, nowMs, synchronized, evaluatedTransitions, planPolicy };
    }

    function presentPlan({ items, settings, nowMs, synchronized, evaluatedTransitions, planPolicy }) {
        const scheduled = synchronized.scheduled;

        scheduled.sort((a, b) => {
            if (settings.orderingStrategy === "arrival") return arrivalCompare(a, b);
            if (a.scheduleStartSeconds !== b.scheduleStartSeconds) {
                return a.scheduleStartSeconds - b.scheduleStartSeconds;
            }
            const priority = priorityCompare(a, b);
            if (priority) return priority;
            const resource = (RESOURCE_ORDER[a._recipe.resource] ?? 99) -
                (RESOURCE_ORDER[b._recipe.resource] ?? 99);
            if (resource) return resource;
            return a._inputIndex - b._inputIndex;
        });

        const resultItems = scheduled.map((task, index) => ({
            ...items[task._inputIndex],
            sequence: index + 1,
            recipe: { ...task._recipe },
            officialCookMethod: { ...task._officialMethod },
            workPriority: task._workPriority,
            cookingStage: { ...task._cookingStage },
            cookingWave: { ...task._cookingWave },
            workWaveRank: task._workWaveRank,
            waveLaunchSeconds: task._waveLaunchSeconds,
            workGroupNumber: task._workGroupNumber,
            workGroupTicketCount: task._workGroupTicketCount,
            workGroupTotal: task._workGroupTotal,
            earlySnack: task._earlySnack,
            preparationLeadSeconds: task._preparationLeadSeconds,
            courseNotBeforeSeconds: Math.round((task._courseNotBeforeSeconds || 0) * 1000) / 1000,
            parallelPizza: task._parallelPizza,
            episodeSyncAlignment: task._episodeSyncAlignment,
            scheduleStartSeconds: Math.round(task.scheduleStartSeconds * 1000) / 1000,
            scheduleFinishSeconds: Math.round(task.scheduleFinishSeconds * 1000) / 1000,
            hamburgerPassSeconds: task._hamburgerPass,
            batchNumber: task.batchNumber,
            lane: task.lane,
            stationEvents: task.stationEvents,
            ovenPassStartSeconds: task.ovenPassStartSeconds?.map(value => Math.round(value * 1000) / 1000),
            passStartSeconds: task.ovenPassStartSeconds?.map(value => Math.round(value * 1000) / 1000),
            ovenPassLanes: task.ovenPassLanes ? [...task.ovenPassLanes] : undefined,
            ovenFeedEvents: task.ovenFeedEvents?.map(event => ({
                ...event,
                startSeconds: Math.round(event.startSeconds * 1000) / 1000
            })),
            slackSeconds: Math.round(task._slackSeconds)
        }));

        const score = resultItems.reduce((sum, item) =>
            sum + Math.max(0, item.scheduleFinishSeconds - Math.max(0, item.slackSeconds)), 0);
        const firstDishSecondsByOrder = {};
        const lastDishSecondsByOrder = {};
        for (const task of scheduled) {
            const orderId = String(task.orderId ?? `item-${task._inputIndex}`);
            const elapsedSeconds = Math.max(0, (nowMs - task._createdAtMs) / 1000);
            const estimate = Math.round(elapsedSeconds + task.scheduleFinishSeconds);
            const first = Math.round(elapsedSeconds + task.scheduleStartSeconds + task._recipe.durationSeconds);
            firstDishSecondsByOrder[orderId] = Math.min(
                firstDishSecondsByOrder[orderId] ?? Number.POSITIVE_INFINITY, first
            );
            lastDishSecondsByOrder[orderId] = Math.max(lastDishSecondsByOrder[orderId] ?? 0, estimate);
        }

        return {
            items: resultItems,
            exact: synchronized.converged,
            score,
            evaluatedTransitions,
            model: "resource-slot-v8",
            firstDishSecondsByOrder,
            lastDishSecondsByOrder,
            syncSpreadSeconds: Math.round(synchronized.spread.maximum),
            syncSpreadByTable: Object.fromEntries(
                Object.entries(synchronized.spread.byTable)
                    .map(([table, spread]) => [table, Math.round(spread)])
            ),
            syncSpreadByOrder: Object.fromEntries(
                Object.entries(synchronized.spread.byEpisode)
                    .map(([episode, spread]) => [episode.split("\u0000")[0], Math.round(spread)])
            ),
            assumptions: {
                targetWaitMinutes: settings.targetWaitMinutes,
                firstBiteTargetMinutes: settings.firstBiteTargetMinutes,
                priorityStrategy: settings.priorityStrategy,
                shortTicketAgeWeight: settings.shortTicketAgeWeight,
                syncAlignment: settings.syncAlignment,
                starterSyncAlignment: settings.starterSyncAlignment,
                sideSyncAlignment: settings.sideSyncAlignment,
                maxSynchronizationHoldSeconds: settings.maxSynchronizationHoldSeconds,
                cookMethodPolicy: "official-6min-then-upper-two-pass-then-upper-one-pass",
                tableSyncPolicy: `bounded-${settings.maxSynchronizationHoldSeconds}-seconds`,
                planPolicy,
                upperFeedSeconds: settings.upperFeedSeconds,
                lowerFeedSeconds: settings.lowerFeedSeconds,
                ovenLanes: 2,
                workGroupMinTickets: settings.workGroupMinTickets,
                workGroupMaxTickets: settings.workGroupMaxTickets,
                workWaveGapSeconds: settings.workWaveGapSeconds,
                starterBeforePizzaGapSeconds: settings.starterBeforePizzaGapSeconds,
                workGroupCount: Math.max(...resultItems.map(item => Number(item.workGroupTotal) || 1)),
                episodePriorityPolicy: settings.orderingStrategy === "arrival" ?
                    "arrival-order" : (settings.priorityStrategy === "short-ticket" ?
                        "due-slack-then-short-ticket" : "due-slack-then-oldest-episode"),
                syncConverged: synchronized.converged,
                syncIterations: synchronized.iterations,
                syncIterationLimit: synchronized.iterationLimit,
                syncStopReason: synchronized.stopReason,
                syncToleranceSeconds: synchronized.syncToleranceSeconds,
                largeBacklogThreshold: Math.max(1, Number(settings.largeBacklogThreshold) || 30),
                anchoredOrderCount: settings.episodeTargetFinishSeconds instanceof Map ?
                    settings.episodeTargetFinishSeconds.size :
                    Object.keys(settings.episodeTargetFinishSeconds || {}).length,
                anchoredTableCount: settings.tableTargetFinishSeconds instanceof Map ?
                    settings.tableTargetFinishSeconds.size :
                    Object.keys(settings.tableTargetFinishSeconds || {}).length,
                resourceNotBeforeSeconds: settings.resourceNotBeforeSeconds || 0,
                stationCapacity: settings.stationCapacity,
                fixedReservationCount: Array.isArray(settings.fixedReservations) ?
                    settings.fixedReservations.length : 0,
                // 工程未計測の料理は、既存のマスタ目安または機器時間だけで同期を計算する。
                hasUntimedManualSteps: resultItems.some(item => item.recipe.hasUntimedManualSteps)
            }
        };
    }

    return {
        STATION_CAPACITY, scheduleKitchenItems, preparePlanBlock, dishFinishSeconds, resolveRecipe, episodeKey, workPriority,
        cookingStage, cookingWave, officialCookMethod, assignWorkGroups
    };
});
