// ==================== CHẶN DỮ LIỆU QUẢNG CÁO YOUTUBE - CHẠY Ở "THẾ GIỚI CHÍNH" (MAIN WORLD) ====================
// LỖI THẬT VỪA PHÁT HIỆN (nhờ bằng chứng thật từ console người dùng): toàn bộ khối code này TRƯỚC
// ĐÂY nằm trong content.js chạy ở "thế giới cô lập" (isolated world) - chế độ MẶC ĐỊNH của content
// script Chrome. Isolated world CÓ CHUNG DOM với trang nhưng KHÔNG chia sẻ các đối tượng JS toàn cục
// (window.fetch, JSON.parse, XMLHttpRequest.prototype...) với trang thật - khi content.js viết
// "window.fetch = function(...){...}", việc ghi đè đó CHỈ có tác dụng trong thế giới riêng của
// EXTENSION, không hề chạm được tới window.fetch mà chính mã JS của YouTube (base.js) đang dùng để
// gọi API thật. Bằng chứng cụ thể: request tới "youtube.com/pagead/adview" (khớp đúng từ khoá trong
// danh sách chặn bên dưới) vẫn được gửi ra mạng thật, xác nhận lớp chặn cũ chưa từng chạm được tới
// lệnh gọi thật của trang.
// SỬA ĐÚNG GỐC: khai báo content script này với "world": "MAIN" trong manifest.json (tính năng
// chuẩn của Manifest V3, Chrome 111+) - cho code chạy THẲNG trong đúng ngữ cảnh JS thật của trang,
// thấy và ghi đè được đúng window.fetch/JSON.parse/XMLHttpRequest mà YouTube thực sự gọi.
// LƯU Ý QUAN TRỌNG: code ở MAIN world KHÔNG được phép dùng bất kỳ API nào của chrome.* (chrome.runtime,
// chrome.storage...) - đây là giới hạn bảo mật của Chrome, trang web thường không được phép chạm vào
// API riêng của extension. File này CHỈ chứa phần xử lý dữ liệu/mạng (không cần báo cáo lên
// background.js) - phần còn lại của content.js (DOM, mute/tua/skip UI, báo cáo huy hiệu qua
// chrome.runtime) vẫn giữ nguyên ở content.js chạy world mặc định (isolated) như cũ.
(function () {
    'use strict';

    // ==================== [ADAPTIVE #2] QUÉT XÓA FIELD QUẢNG CÁO THEO PATTERN (TỰ THÍCH NGHI) ====================
    // Thay vì chỉ xóa đúng tên key đã biết trước (sẽ lọt ngay khi YouTube đổi tên field mới),
    // quét đệ quy toàn bộ object theo REGEX để tự bắt được field ad/sponsor mới phát sinh.
    // AN TOÀN: có danh sách loại trừ tường minh cho các field TRÙNG TIỀN TỐ "ad" nhưng KHÔNG
    // phải quảng cáo (vd "adaptiveFormats" chứa stream video thật — xóa nhầm sẽ mất hình/tiếng),
    // và có giới hạn độ sâu + WeakSet chống lặp vô hạn để không ảnh hưởng hiệu năng.
    const AD_KEY_REGEX = /^(ad[A-Z][a-zA-Z]*|playerAds?|companionAd[a-zA-Z]*|instreamAd[a-zA-Z]*|midrollFreqCap[a-zA-Z]*|adBreak[a-zA-Z]*|bytesAd[a-zA-Z]*)$/;
    const AD_KEY_EXCLUDE = new Set([
        'adaptiveFormats', 'adaptiveFormat', 'address', 'additionalDetails',
        'additionalRenderer', 'additionalContents', 'adaptiveFormatsList'
    ]);

    const sanitizeAdFieldsDeep = (obj, depth, seen) => {
        if (!obj || typeof obj !== 'object' || depth > 8) return;
        if (seen.has(obj)) return;
        seen.add(obj);

        if (Array.isArray(obj)) {
            for (let i = 0; i < obj.length; i++) sanitizeAdFieldsDeep(obj[i], depth + 1, seen);
            return;
        }

        for (const key of Object.keys(obj)) {
            if (AD_KEY_EXCLUDE.has(key)) continue;
            if (AD_KEY_REGEX.test(key)) {
                try {
                    if (Array.isArray(obj[key])) obj[key] = [];
                    else delete obj[key];
                } catch (e) {}
                continue;
            }
            sanitizeAdFieldsDeep(obj[key], depth + 1, seen);
        }
    };

    const sanitizeAdFields = (obj) => {
        try { sanitizeAdFieldsDeep(obj, 0, new WeakSet()); } catch (e) {}
    };

    // ==================== THAO TÚNG DỮ LIỆU BÓC LỘT SÂU TÀNG HÌNH ====================
    const manipulatePlayerResponse = (obj) => {
    if (!obj || typeof obj !== 'object') return;

    // [Thử nghiệm né lịch ad từ gốc] Kiểm tra trạng thái GỐC (trước khi bị ép về "OK" bên dưới) —
    // nếu lần gửi request vừa spoof clientScreen mà đổi ra UNPLAYABLE thật, tắt vĩnh viễn spoof
    // trong phiên này ngay lập tức để không lặp lại sai lầm.
    if (clientScreenSpoofApplied && obj.playabilityStatus &&
        (obj.playabilityStatus.status === 'UNPLAYABLE' || obj.playabilityStatus.status === 'ERROR')) {
        clientScreenSpoofDisabled = true;
    }

    // Ép trạng thái phát được
    if (obj.playabilityStatus) {
        if (obj.playabilityStatus.status === "UNPLAYABLE" ||
            obj.playabilityStatus.status === "LOGIN_REQUIRED" ||
            obj.playabilityStatus.errorScreen ||
            obj.playabilityStatus.messages) {
            obj.playabilityStatus.status = "OK";
            delete obj.playabilityStatus.errorScreen;
            delete obj.playabilityStatus.messages;
            obj.playabilityStatus.playableInEmbed = true;
        }
    }

    // Chỉ xóa quảng cáo — KHÔNG đụng format / config video
    if (obj.adPlacements) obj.adPlacements = [];
    if (obj.playerAds) delete obj.playerAds;
    if (obj.adSlots) obj.adSlots = [];
    if (obj.adBreakHeartbeatParams) delete obj.adBreakHeartbeatParams;
    if (obj.adBreakServiceConfig) delete obj.adBreakServiceConfig;

    // Xóa enforcement
    if (obj.auxiliaryUi && obj.auxiliaryUi.messageRenderers) {
        delete obj.auxiliaryUi.messageRenderers.enforcementMessageViewModel;
    }

    // [Đối chiếu từ AdGuard] Nới khoảng tốc độ cho phép của player: khi minimumPlaybackRate VÀ
    // maximumPlaybackRate đều = 100 (tức chỉ cho phép đúng 1.0x), chính player sẽ tự động RESET
    // mọi lần script gán video.playbackRate khác 1x — đây là nguyên nhân thực sự khiến việc ép
    // playbackRate=16 lúc có ad đôi khi không có tác dụng (không phải do polling chậm). Nới lên
    // 25–200 (0.25x-2.0x, đúng mức AdGuard dùng) để player CHO PHÉP thật sự thay đổi tốc độ.
    const gvsc = obj.playerConfig && obj.playerConfig.granularVariableSpeedConfig;
    if (gvsc && gvsc.minimumPlaybackRate === 100 && gvsc.maximumPlaybackRate === 100) {
        gvsc.minimumPlaybackRate = 25;
        gvsc.maximumPlaybackRate = 200;
    }

    // [Đối chiếu từ AdGuard] Xoá cờ mute-khi-bắt-đầu nếu có, để video không bị câm tiếng sẵn khi
    // vào trang xem bình thường (không phải do ad).
    if (obj.playerConfig && obj.playerConfig.audioConfig && obj.playerConfig.audioConfig.muteOnStart) {
        delete obj.playerConfig.audioConfig.muteOnStart;
    }

    // Đệ quy
    if (obj.playerResponse) manipulatePlayerResponse(obj.playerResponse);
    if (obj.response) manipulatePlayerResponse(obj.response);
};

    try {
    const nativeParse = JSON.parse;
    JSON.parse = function(text, reviver) {
        const res = nativeParse.apply(this, arguments);
        if (res && typeof res === 'object') {
            // Kiểm tra nhanh: Chỉ xử lý nếu JSON thực sự chứa các key quảng cáo/playability
            const isTarget = res.playabilityStatus || res.adPlacements || res.playerAds || res.playerResponse || res.auxiliaryUi;
            if (isTarget) {
                manipulatePlayerResponse(res);
                sanitizeAdFields(res);
            }
        }
        return res;
    };
} catch (e) {}

    try {
    const nativeJson = Response.prototype.json;
    Response.prototype.json = async function() {
        const data = await nativeJson.apply(this, arguments);
        if (data && typeof data === 'object') {
            manipulatePlayerResponse(data);
            sanitizeAdFields(data);
            if (data.playerResponse) manipulatePlayerResponse(data.playerResponse);
        }
        return data;
    };
} catch (e) {}
// Chặn sớm dữ liệu ads có sẵn trên trang
try {
    if (window.ytInitialPlayerResponse) {
        manipulatePlayerResponse(window.ytInitialPlayerResponse);
        sanitizeAdFields(window.ytInitialPlayerResponse);
    }
    Object.defineProperty(window, 'ytInitialPlayerResponse', {
        configurable: true,
        set: function(val) {
            if (val && typeof val === 'object') {
                manipulatePlayerResponse(val);
                sanitizeAdFields(val);
            }
            this._ytInitialPlayerResponse = val;
        },
        get: function() {
            return this._ytInitialPlayerResponse;
        }
    });
} catch (e) {}
    // ==================== PROXY YTPLAYER GLOBAL CONFIG ====================
    const proxyPlayerConfig = () => {
      if (window.ytplayer && window.ytplayer.config) {
        let currentConfig = window.ytplayer.config;
        window.ytplayer.config = new Proxy(currentConfig, {
          set: function(target, prop, value) {
            if (prop === 'args' || prop === 'playerResponse') {
              if (value && typeof value === 'object') {
                manipulatePlayerResponse(value);
                sanitizeAdFields(value);
              } else if (value && typeof value === 'string') {
                try {
                  let parsed = JSON.parse(value);
                  manipulatePlayerResponse(parsed);
                  sanitizeAdFields(parsed);
                  value = JSON.stringify(parsed);
                } catch (e) {}
              }
            }
            target[prop] = value;
            return true;
          }
        });
        if (window.ytplayer.config.args) { manipulatePlayerResponse(window.ytplayer.config.args); sanitizeAdFields(window.ytplayer.config.args); }
        if (window.ytplayer.config.playerResponse) { manipulatePlayerResponse(window.ytplayer.config.playerResponse); sanitizeAdFields(window.ytplayer.config.playerResponse); }
      }
    };
    const configInterval = setInterval(() => {
      if (window.ytplayer) {
        proxyPlayerConfig();
        clearInterval(configInterval);
      }
    }, 10);
    setTimeout(() => clearInterval(configInterval), 5000);

    // ==================== ĐÁNH CHẶN YTCFG CHỐNG HONEY BADGER QUÉT NGẦM ====================
    const interceptYtcfg = () => {
        const sanitizeConfig = (obj) => {
            if (obj && typeof obj === 'object') {
                if (obj.EXPERIMENTS_FOR_HONEY_BADGER) obj.EXPERIMENTS_FOR_HONEY_BADGER = [];
                if (obj.FeaturesUnderDeploy && obj.FeaturesUnderDeploy.control_flow_enforcement) obj.FeaturesUnderDeploy.control_flow_enforcement = false;
                if (obj.wv_control_flow_enforcement_enabled) obj.wv_control_flow_enforcement_enabled = false;
                if (obj.disable_adblock_detection === false) obj.disable_adblock_detection = true;
            }
        };
        if (window.ytcfg && window.ytcfg.set && !window.ytcfg.set.isProxied) {
            const nativeSet = window.ytcfg.set;
            window.ytcfg.set = function(first) {
                if (first && typeof first === 'object') sanitizeConfig(first);
                return nativeSet.apply(this, arguments);
            };
            window.ytcfg.set.isProxied = true;
            if (window.ytcfg.data_) sanitizeConfig(window.ytcfg.data_);
        }
    };
    interceptYtcfg();

    // ==================== [Đối chiếu từ AdGuard] VÔ HIỆU HÓA HOOK "onAbnormalityDetected" ====================
    // Soi code thật của AdGuard AdBlocker (extension đang cài trên máy) cho thấy YouTube có 1
    // callback nội bộ tên đúng là "onAbnormalityDetected" (chạy qua .then() của Promise) — rất có
    // khả năng đây là hook giám sát "bất thường" (adblock/tự động hoá) phía client. Vô hiệu hóa
    // bằng cách thay callback đó thành hàm rỗng ngay khi nó được truyền vào .then(), không đụng gì
    // tới các callback khác — an toàn vì chỉ no-op đúng 1 hàm có tên trùng khớp, không đoán mò.
    try {
        const nativeThen = Promise.prototype.then;
        Promise.prototype.then = new Proxy(nativeThen, {
            apply(target, thisArg, args) {
                const cb = args[0];
                if (typeof cb === 'function' && cb.toString().includes('onAbnormalityDetected')) {
                    args[0] = function () {};
                }
                return Reflect.apply(target, thisArg, args);
            }
        });
    } catch (e) {}

    // ==================== STEALTH REPORTING INTERCEPTOR (OPTIMIZED) ====================

// 1. Chỉ lọc các endpoint tracking/quảng cáo thực sự (Đã loại bỏ: innertube, playback, ytcfg, signal)
const TRACKING_KEYWORDS = /ptracking|ad_status|conversion|bat\.bing|pagead|virtualadview|doubleclick|googlesyndication|google-analytics|analytics|player_204|ad_impression|log_event|youtubei\/v1\/ad|youtubei\/v1\/attest|ad_break|report_ad|partnerwide|enforcement|adblock|instream|get_midroll|adunit|pagead\/adview|pcs\/view|youtubei\/v1\/log_event|youtubei\/v1\/player\/ad|ad_break_heartbeat|ad_progress|\/ad_|\.adsense\.|adserver|adservice/;

const shouldBlockTrackingRequest = (url) => {
    if (!url) return false;
    try {
        const urlString = (typeof url === 'string' ? url : url.url || url.toString()).toLowerCase();
        return TRACKING_KEYWORDS.test(urlString);
    } catch (e) {
        return false;
    }
};

// ==================== [THỬ NGHIỆM] NÉ LỊCH CHÈN QUẢNG CÁO TỪ GỐC (RỦI RO — TỰ TẮT KHI LỖI) ====================
// Ý tưởng (tự viết lại theo cách hiểu riêng sau khi nghiên cứu cơ chế chung của các trình chặn
// quảng cáo khác, KHÔNG sao chép code của họ): request gửi lên endpoint player của YouTube mang
// theo "context.client.clientScreen" — mô tả người dùng đang xem từ đâu (trang watch, trang kênh,
// miniplayer...). Đổi giá trị này có thể khiến server quyết định ÍT/KHÔNG chèn quảng cáo ngay từ
// đầu, thay vì phải xử lý sau khi ad đã bắt đầu tải như các bước trước.
// AN TOÀN BẮT BUỘC: chỉ thử trên watch page bình thường (không đụng shorts/live/embed vì các loại
// này dễ vỡ hơn với context lạ), và ĐỌC MANIFEST NHỎ: chỉ thử tinh chỉnh, tự vĩnh viễn tắt trong
// PHIÊN HIỆN TẠI ngay khi phát hiện response trả về UNPLAYABLE/ERROR thật (kiểm tra ở
// manipulatePlayerResponse phía trên, trước khi trạng thái đó bị ép về "OK").
let clientScreenSpoofDisabled = false;
let clientScreenSpoofApplied = false;

const isPlayerEndpointUrl = (url) => typeof url === 'string' && /\/youtubei\/v1\/player(\?|\/|$)/.test(url);

const isSafeToSpoofContext = () =>
    !clientScreenSpoofDisabled &&
    !location.pathname.startsWith('/shorts/') &&
    !location.pathname.startsWith('/live/') &&
    !location.href.includes('/embed/');

// Sửa NGUYÊN VĂN chuỗi JSON của body trước khi gửi đi (an toàn hơn parse-sửa-stringify vì giữ
// nguyên định dạng gốc, tránh làm hỏng field lạ mà mình không biết hết cấu trúc).
const trySpoofPlayerRequestBody = (bodyStr) => {
    if (typeof bodyStr !== 'string' || !isSafeToSpoofContext()) return bodyStr;
    if (!bodyStr.includes('"clientName":"WEB"') || bodyStr.includes('"clientScreen"')) return bodyStr;
    try {
        const patched = bodyStr.replace(
            /"clientName":"WEB"/,
            '"clientName":"WEB","clientScreen":"CHANNEL"'
        );
        if (patched !== bodyStr) clientScreenSpoofApplied = true;
        return patched;
    } catch (e) {
        return bodyStr;
    }
};

// 2. Chặn navigator.sendBeacon
const nativeSendBeacon = navigator.sendBeacon ? navigator.sendBeacon.bind(navigator) : null;
if (nativeSendBeacon) {
    navigator.sendBeacon = function(url, data) {
        if (shouldBlockTrackingRequest(url)) {
            return true; // Giả lập đã gửi thành công
        }
        return nativeSendBeacon(url, data);
    };
}

// 3. Chặn XMLHttpRequest
const nativeOpen = XMLHttpRequest.prototype.open;
const nativeSend = XMLHttpRequest.prototype.send;

XMLHttpRequest.prototype.open = function(method, url) {
    // Chỉ đánh dấu request này có thuộc diện bị chặn hay không
    this.__isBlockedTracking = shouldBlockTrackingRequest(url);
    this.__isPlayerRequest = isPlayerEndpointUrl(url);
    return nativeOpen.apply(this, arguments);
};

XMLHttpRequest.prototype.send = function(body) {
    if (this.__isPlayerRequest && typeof body === 'string') {
        body = trySpoofPlayerRequestBody(body);
        arguments[0] = body;
    }
    if (this.__isBlockedTracking) {
        // Giả lập phản hồi thành công (200 OK) tại bước send()
        Object.defineProperties(this, {
            status: { value: 200, writable: false },
            statusText: { value: 'OK', writable: false },
            readyState: { value: 4, writable: false },
            responseText: { value: '{}', writable: false },
            response: { value: '{}', writable: false }
        });

        setTimeout(() => {
            if (typeof this.onreadystatechange === 'function') this.onreadystatechange();
            if (typeof this.onload === 'function') this.onload();
        }, 1);

        return; // Dừng không cho gửi request thật
    }
    return nativeSend.apply(this, arguments);
};

// 4. Chặn window.fetch
const nativeFetch = window.fetch.bind(window);
window.fetch = async function(input, init) {
    let url = '';
    if (typeof input === 'string') {
        url = input;
    } else if (input instanceof Request || (input && input.url)) {
        url = input.url;
    } else if (input && typeof input.toString === 'function') {
        url = input.toString();
    }

    if (shouldBlockTrackingRequest(url)) {
        // Bắt chước response JSON rỗng chuẩn 200 OK
        return new Response('{}', {
            status: 200,
            statusText: 'OK',
            headers: { 'Content-Type': 'application/json' }
        });
    }

    if (isPlayerEndpointUrl(url) && init && typeof init.body === 'string') {
        init = { ...init, body: trySpoofPlayerRequestBody(init.body) };
    }
    return nativeFetch(input, init);
};
})();

// ==================== MỞ KHOÁ CUỘN / BẤM SAU KHI ẨN BẢNG CHỐNG CHẶN QUẢNG CÁO (MAIN WORLD) ====================
// LỖI THẬT: content2.js (isolated world) ẩn bảng enforcement/mealbar bằng CSS rồi .remove(), và có gọi
// el.close() "để Polymer mở khoá cuộn" - nhưng ở isolated world, phương thức close() của
// tp-yt-paper-dialog (do mã Polymer của TRANG định nghĩa) KHÔNG tồn tại → close() chưa từng chạy.
// Hộp thoại MODAL vẫn "đang mở" trong mắt YouTube: lớp phủ tp-yt-iron-overlay-backdrop trong suốt nằm
// đè toàn trang (đã tái hiện trên YouTube thật: elementFromPoint giữa màn hình = backdrop) → không bấm
// được gì / trông như bị khoá cuộn, tới khi tải lại trang.
// SỬA: ở MAIN world có đủ API Polymer → đóng hộp thoại ĐÚNG CÁCH (close()) ngay khi nó xuất hiện, trước
// khi content2.js kịp gỡ; và lưới an toàn gỡ backdrop/khoá overflow còn sót khi không còn hộp thoại
// nào thực sự đang hiện.
(function () {
    'use strict';
    // Nội dung mà extension CHỦ ĐỘNG ẩn (khớp danh sách CSS trong content2.js) - chỉ đóng những hộp thoại này,
    // không đụng hộp thoại người dùng tự mở (Chia sẻ, Lưu, Báo cáo...).
    const HIDDEN_BY_EXTENSION = 'ytd-enforcement-message-view-model, yt-mealbar-promo-renderer, ytmusic-mealbar-promo-renderer';

    const isShown = (el) => {
        if (!el || !el.isConnected) return false;
        const cs = getComputedStyle(el);
        return cs.display !== 'none' && cs.visibility !== 'hidden' && el.getClientRects().length > 0;
    };

    // Chỉ can thiệp khoá cuộn/backdrop SAU KHI đã thật sự thấy bảng bị extension ẩn trong phiên trang này
    // → không phá các trường hợp YouTube khoá cuộn hợp lệ (menu trái trên màn hình hẹp, hộp thoại thật...).
    let hiddenPopupSeen = false;

    const closeHiddenDialogs = () => {
        if (document.querySelector(HIDDEN_BY_EXTENSION)) hiddenPopupSeen = true;
        document.querySelectorAll('tp-yt-paper-dialog').forEach(d => {
            if (d.opened && d.querySelector(HIDDEN_BY_EXTENSION) && typeof d.close === 'function') {
                try { d.close(); } catch (e) {}
            }
        });
    };
    
	const cleanGhostDialogs = () => {
    document.querySelectorAll('tp-yt-paper-dialog').forEach(d => {
        if (!d.opened) return;
        const cs = getComputedStyle(d);
        // Dialog ma: opened=true nhưng đã ẩn hoặc rỗng
        if (cs.display === 'none' || cs.visibility === 'hidden' || !d.firstElementChild || (d.textContent || '').trim() === '') {
            try {
                if (typeof d.close === 'function') d.close();
            } catch (e) {}
            try { d.opened = false; } catch (e) {}
            d.removeAttribute('opened');
        }
    });
};

    const releaseStuckLocks = () => {
    if (!hiddenPopupSeen) return;

    const anyDialogShown = [...document.querySelectorAll('tp-yt-paper-dialog')]
        .some(d => d.opened && isShown(d));

    // Dọn backdrop dù dialog đã ẩn
    document.querySelectorAll('tp-yt-iron-overlay-backdrop').forEach(b => {
        if (b.opened || b.classList.contains('opened') || getComputedStyle(b).display !== 'none') {
            try { if (typeof b.close === 'function') b.close(); } catch (e) {}
            b.classList.remove('opened');
            b.style.setProperty('display', 'none', 'important');
            // Nếu muốn triệt để hơn thì bỏ comment dòng dưới:
            // b.remove();
        }
    });

    if (anyDialogShown) return; // còn dialog thật thì thôi không đụng overflow

    [document.documentElement, document.body].forEach(el => {
        if (!el) return;
        if (el.style.overflow === 'hidden' || el.style.overflowY === 'hidden') {
            el.style.removeProperty('overflow');
            el.style.removeProperty('overflow-y');
        }
        if (el === document.body && el.style.position === 'fixed') {
            el.style.removeProperty('position');
        }
    });
};

    let scheduled = false;
    const check = () => {
    if (scheduled) return;
    scheduled = true;
    Promise.resolve().then(() => {
        scheduled = false;
        closeHiddenDialogs();
        cleanGhostDialogs();   // ← thêm dòng này
        releaseStuckLocks();
    });
};

    // Chỉ theo dõi ytd-popup-container (nơi YouTube chèn mọi hộp thoại) - KHÔNG theo dõi cả body với
    // subtree (YouTube đổi DOM liên tục → tốn CPU). Chưa có thì chờ, lưới an toàn 2s lo trong lúc chờ.
    const observePopupContainer = () => {
        const container = document.querySelector('ytd-popup-container');
        if (!container) { setTimeout(observePopupContainer, 1000); return; }
        new MutationObserver(check).observe(container, { childList: true, subtree: true });
    };

    const start = () => {
        observePopupContainer();
        new MutationObserver(check).observe(document.documentElement, { attributes: true, attributeFilter: ['style'] });
        if (document.body) new MutationObserver(check).observe(document.body, { attributes: true, attributeFilter: ['style'] });
        // Lưới an toàn thưa (nhẹ): phòng trường hợp sự kiện DOM bị lỡ
        setInterval(check, 2000);
        check();
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
    else start();
})();
