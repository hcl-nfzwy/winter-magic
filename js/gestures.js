/**
 * MediaPipe 手势识别。
 *
 * 设计前提：这一整块都是「锦上添花」。没有摄像头、用户拒绝授权、CDN 连不上，
 * 都只会让手势失效，绝不能影响 3D 场景的渲染 —— 旧版本把 `await initMediaPipe()`
 * 放在 init() 里且没有兜底，模型下载一失败就永远停在 loading 界面。
 */
import { FilesetResolver, HandLandmarker } from '@mediapipe/tasks-vision';
import { CONFIG, STATE } from './config.js?v=starblue1225';
import { particleSystem } from './particle.js?v=starblue1225';
import { setStatus, setDebug } from './ui.js?v=starblue1225';

const WASM_PATH = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.3/wasm';
const MODEL_PATH =
    'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';

const MODE_LABEL = {
    TREE: '握拳 · 聚成树',
    SCATTER: '张开 · 星云',
    FOCUS: '捏合 · 看照片',
};

// 连续出错多少帧才提示用户（偶发单帧失败不值得打扰）
const ERROR_LIMIT = 30;

let handLandmarker = null;
let video = null;
let lastVideoTime = -1;
let consecutiveErrors = 0;
let lastDetectionAt = 0;
let initPromise = null;
let cameraStream = null;
let detectionFrameId = 0;
let lifecycleId = 0;
let lastStatusText = '';
let lastDebugUpdateAt = 0;
const DETECTION_INTERVAL_MS = 80; // 手机约 12 FPS，进一步缩短手势识别等待

/** @returns {Promise<boolean>} 手势是否成功启用 */
export async function initGestures() {
    if (handLandmarker && cameraStream) return true;
    if (initPromise) return initPromise;
    initPromise = startGestures();
    try { return await initPromise; } finally { initPromise = null; }
}

async function startGestures() {
    const runId = ++lifecycleId;
    video = document.getElementById('webcam');

    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
        disableWebcamUI('浏览器不支持摄像头 · 请用 Safari/Chrome 打开，鼠标仍可操作');
        return false;
    }

    // 必须在用户点击按钮后立即请求摄像头；不要先 await 模型下载，
    // 否则 iOS Safari 可能丢失用户手势上下文并拒绝摄像头请求。
    let stream;
    try {
        stream = await navigator.mediaDevices.getUserMedia({
            audio: false,
            video: { facingMode: 'user', width: { ideal: 224, max: 256 }, height: { ideal: 168, max: 192 }, frameRate: { ideal: 12, max: 15 } },
        });
        if (runId !== lifecycleId || document.hidden) {
            stream.getTracks().forEach((track) => track.stop());
            return false;
        }
        cameraStream = stream;
        video.srcObject = stream;
        video.muted = true;
        video.playsInline = true;
        await video.play();
        if (runId !== lifecycleId || document.hidden) {
            stream.getTracks().forEach((track) => track.stop());
            if (cameraStream === stream) cameraStream = null;
            if (video.srcObject === stream) video.srcObject = null;
            return false;
        }
    } catch (err) {
        console.warn('[tree] 摄像头不可用', err);
        const message = err?.name === 'NotAllowedError'
            ? '摄像头权限未允许 · 请在浏览器设置中开启'
            : err?.name === 'NotReadableError'
                ? '摄像头正被其他应用占用'
                : '摄像头启动失败 · 鼠标仍可操作';
        disableWebcamUI(message);
        return false;
    }

    try {
        const vision = await FilesetResolver.forVisionTasks(WASM_PATH);
        // 移动设备优先使用 CPU，避免部分 iPhone WebKit 的 GPU delegate 崩溃。
        const landmarker = await HandLandmarker.createFromOptions(vision, {
            baseOptions: { modelAssetPath: MODEL_PATH, delegate: 'CPU' },
            runningMode: 'VIDEO',
            numHands: 1,
        });
        if (runId !== lifecycleId || document.hidden) {
            landmarker.close();
            stream.getTracks().forEach((track) => track.stop());
            if (cameraStream === stream) cameraStream = null;
            if (video.srcObject === stream) video.srcObject = null;
            return false;
        }
        handLandmarker = landmarker;
        lastVideoTime = -1;
        consecutiveErrors = 0;
        lastDetectionAt = 0;
        lastStatusText = '';
        lastDebugUpdateAt = 0;
        if (video.readyState >= 2) predictWebcam(runId);
        else video.addEventListener('loadeddata', () => predictWebcam(runId), { once: true });
        showStatus('摄像头已开启，伸手试试');
        return true;
    } catch (err) {
        console.warn('[tree] 手势模型加载失败，仅鼠标模式可用', err);
        stream.getTracks().forEach((track) => track.stop());
        cameraStream = null;
        video.srcObject = null;
        disableWebcamUI('手势模型加载失败 · 鼠标仍可操作');
        return false;
    }
}

function disableWebcamUI(message) {
    const wrapper = document.getElementById('webcam-wrapper');
    if (wrapper) wrapper.style.display = 'none';
    showStatus(message);
}

function showStatus(message) {
    if (message === lastStatusText) return;
    lastStatusText = message;
    setStatus(message);
}

function predictWebcam(runId = lifecycleId) {
    if (runId !== lifecycleId || !handLandmarker || document.hidden || !video) return;
    // 只保留一个识别帧循环；页面隐藏或释放资源时通过 lifecycleId 使旧循环失效。
    detectionFrameId = requestAnimationFrame(() => predictWebcam(runId));

    if (video.currentTime === lastVideoTime) return;
    const now = performance.now();
    if (now - lastDetectionAt < DETECTION_INTERVAL_MS) return;
    lastDetectionAt = now;
    lastVideoTime = video.currentTime;

    try {
        processGestures(handLandmarker.detectForVideo(video, performance.now()));
    } catch (err) {
        // 偶发一帧失败无所谓，下一帧再来；连续失败才值得提醒
        if (++consecutiveErrors === ERROR_LIMIT) {
            console.warn(`[tree] 手势识别连续 ${ERROR_LIMIT} 帧出错，已降级为鼠标操作`, err);
            showStatus('手势识别异常 · 鼠标仍可操作');
        }
        return;
    }

    consecutiveErrors = 0;
}

/**
 * 用「相对比例」而非绝对像素距离判定手势，
 * 这样手离摄像头远近不同也能稳定识别。
 */
function processGestures(result) {
    if (!result.landmarks?.length) {
        STATE.hand.detected = false;
        showStatus('未检测到手');
        return;
    }

    const lm = result.landmarks[0];
    const wrist = lm[0];
    const middleMCP = lm[9];   // 中指指根

    // 以「手腕→中指指根」为基准长度，抵消远近带来的尺度差异。
    // 这道门槛必须在写 STATE.hand 之前：手太小说明人离得很远或识别不稳，
    // 此时的坐标抖得厉害，一旦写进去就会直接甩动 SCATTER 模式下的视角。
    const handSize = Math.hypot(middleMCP.x - wrist.x, middleMCP.y - wrist.y);
    if (handSize < CONFIG.gestures.minHandSize) {
        STATE.hand.detected = false;
        return;
    }

    const wasDetected = STATE.hand.detected;
    STATE.hand.detected = true;

    // 取负号做镜像；首次检测直接跟随，后续轻度平滑以减少抖动但不拖慢响应。
    const targetX = -(middleMCP.x - 0.5) * 2;
    const targetY = (middleMCP.y - 0.5) * 2;
    const smoothing = 0.85;
    if (!wasDetected) {
        STATE.hand.x = targetX;
        STATE.hand.y = targetY;
    } else {
        STATE.hand.x += (targetX - STATE.hand.x) * smoothing;
        STATE.hand.y += (targetY - STATE.hand.y) * smoothing;
    }

    const tips = [lm[8], lm[12], lm[16], lm[20]];
    const avgTipDist =
        tips.reduce((sum, t) => sum + Math.hypot(t.x - wrist.x, t.y - wrist.y), 0) / tips.length;

    const extensionRatio = avgTipDist / handSize;
    const pinchRatio = Math.hypot(lm[4].x - lm[8].x, lm[4].y - lm[8].y) / handSize;

    const now = performance.now();
    if (now - lastDebugUpdateAt > 400) {
        setDebug(`size ${handSize.toFixed(3)} · ext ${extensionRatio.toFixed(2)} · pinch ${pinchRatio.toFixed(2)}`);
        lastDebugUpdateAt = now;
    }

    const g = CONFIG.gestures;

    // 先判握拳：否则大拇指贴近食指时会被误判成「捏合」
    if (extensionRatio < g.fistExtensionRatio) {
        STATE.mode = 'TREE';
        STATE.focusTarget = null;
    } else if (pinchRatio < g.pinchRatio) {
        if (STATE.mode !== 'FOCUS') {
            STATE.mode = 'FOCUS';
            const photos = particleSystem.filter((p) => p.type === 'PHOTO');
            STATE.focusTarget = photos.length
                ? photos[Math.floor(Math.random() * photos.length)].mesh
                : null;
        }
    } else if (extensionRatio > g.openExtensionRatio) {
        STATE.mode = 'SCATTER';
        STATE.focusTarget = null;
    }

    showStatus(MODE_LABEL[STATE.mode] ?? STATE.mode);
}

// 页面进入后台或切换标签时立即释放摄像头和模型，防止 iOS WebView 累积占用内存。
function releaseGestureResources() {
    lifecycleId++;
    if (detectionFrameId) cancelAnimationFrame(detectionFrameId);
    detectionFrameId = 0;
    if (cameraStream) cameraStream.getTracks().forEach((track) => track.stop());
    cameraStream = null;
    if (video) {
        video.pause();
        video.srcObject = null;
    }
    if (handLandmarker) {
        handLandmarker.close();
        handLandmarker = null;
    }
    lastVideoTime = -1;
    lastDetectionAt = 0;
    consecutiveErrors = 0;
    lastStatusText = '';
    lastDebugUpdateAt = 0;
    STATE.hand.detected = false;
}

document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
        releaseGestureResources();
        window.dispatchEvent(new CustomEvent('tree-gesture-paused'));
    }
});
