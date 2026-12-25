/**
 * 入口：按顺序搭好场景，先跑起渲染循环，再去后台加载手势模型。
 */
import { CONFIG, STATE, applyQuality } from './config.js?v=starblue1225';
import { initScene, composer, renderer, scene, camera, controls, mainGroup, clock, isMobileRenderer } from './scene.js?v=starblue1225';
import { createTree, createDust, updateStar } from './tree.js?v=dreamstar1225';
import { createSnow, updateSnow } from './snow.js?v=dreamstar1225';
import { initPhotos, loadInitialPhotos } from './photos.js?v=starblue1225';
import { updateParticles } from './particle.js?v=starblue1225';
import { initGestures } from './gestures.js?v=starblue1225';
import { initUI, hideLoader, setStatus } from './ui.js?v=starblue1225';
import { initDemo, isDemoMode, updateDemo } from './demo.js?v=starblue1225';
import { particleSystem } from './particle.js?v=starblue1225';

function boot() {
    const tier = applyQuality();
    console.info(
        `[tree] 画质档位：${tier}（装饰物 ${CONFIG.particles.count} / 金尘 ${CONFIG.particles.dustCount} / 雪花 ${CONFIG.particles.snowCount}）` +
        ' · 可用 ?quality=high|medium|low 强制指定'
    );

    // 要在 initUI 之前确定，否则首次引导会盖在演示画面上
    initDemo(pickRandomPhoto);

    initScene();
    createTree();
    createDust();
    createSnow();
    initPhotos();
    initUI();

    // 手机上默认收起上传/音乐等按钮，避免遮挡 3D 圣诞树。
    const uiLayer = document.getElementById('ui-layer');
    const mobileMenuToggle = document.getElementById('mobile-menu-toggle');
    mobileMenuToggle?.addEventListener('click', () => {
        const isOpen = uiLayer.classList.toggle('mobile-controls-open');
        mobileMenuToggle.textContent = isOpen ? '✕ 收起' : '☰ 操作';
        mobileMenuToggle.setAttribute('aria-expanded', String(isOpen));
    });

    // 关键：先让画面动起来再做别的。
    // 旧版本要 await 完 MediaPipe 才调 animate()，模型下载失败就是一片永久黑屏。
    animate();
    hideLoader();

    loadInitialPhotos();

    if (isDemoMode()) return;

    const cameraButton = document.getElementById('camera-btn');
    cameraButton?.addEventListener('click', async () => {
        cameraButton.disabled = true;
        cameraButton.textContent = '正在启动摄像头…';
        const ok = await initGestures();
        cameraButton.textContent = ok ? '手势控制已开启' : '重新开启手势控制';
        cameraButton.disabled = false;
        if (!ok) console.info('[tree] 手势不可用，可继续用鼠标/触摸拖拽控制');
    });
}

/** 随机挑一张照片作为 FOCUS 目标。 */
function pickRandomPhoto() {
    const photos = particleSystem.filter((p) => p.type === 'PHOTO');
    return photos.length ? photos[Math.floor(Math.random() * photos.length)].mesh : null;
}

let lastMobileFrameAt = 0;
let animationFrameId = 0;
function animate() {
    // 同一时刻只允许一个待执行帧；避免从后台恢复时产生重复渲染循环。
    if (document.hidden || animationFrameId) return;
    animationFrameId = requestAnimationFrame(() => {
        animationFrameId = 0;
        if (document.hidden) return;
        renderFrame();
        animate();
    });
}

function renderFrame() {
    // 手机端限制在约 30 FPS，为摄像头与 MediaPipe 留出 CPU 余量。
    if (isMobileRenderer) {
        const now = performance.now();
        if (now - lastMobileFrameAt < 33) return;
        lastMobileFrameAt = now;
    }

    const dt = Math.min(clock.getDelta(), 0.1); // 切回标签页时 dt 会很大，钳一下防止粒子瞬移

    updateDemo(dt, pickRandomPhoto);
    updateRotation(dt);

    // 必须在 updateParticles 之前刷新：FOCUS 模式要把世界坐标换算回 mainGroup
    // 的局部坐标，而 matrixWorld 默认要等到 render() 才更新 —— 那样用的就是上一帧
    // 的朝向，被选中的照片在树旋转时会跟着飘而不是钉在镜头前。
    mainGroup.updateMatrixWorld(true);

    updateParticles(dt, STATE.mode, STATE.focusTarget);
    updateSnow(dt);
    updateStar();

    controls.update();
    if (composer) composer.render();
    else renderer.render(scene, camera);
}

/** 手势散开时由手的位置驱动旋转，否则缓慢自转。 */
function updateRotation(dt) {
    if (STATE.mode === 'SCATTER' && STATE.hand.detected) {
        const targetY = STATE.hand.x * Math.PI * 0.9;
        const targetX = STATE.hand.y * Math.PI * 0.25;
        STATE.rotation.y += (targetY - STATE.rotation.y) * 7.0 * dt;
        STATE.rotation.x += (targetX - STATE.rotation.x) * 4.5 * dt;
    } else if (!STATE.userControllingCamera) {
        const spin = STATE.mode === 'TREE' ? 0.3 : 0.1;
        STATE.rotation.y += spin * dt;
        if (STATE.mode === 'TREE') {
            STATE.rotation.x += (0 - STATE.rotation.x) * 2.0 * dt;
        }
    }

    mainGroup.rotation.y = STATE.rotation.y;
    mainGroup.rotation.x = STATE.rotation.x;
}

// 页面切到后台时暂停整套 3D 帧循环，回到前台再恢复；不改变前台画质。
document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
        lastMobileFrameAt = 0;
        animate();
    }
});

window.addEventListener('tree-gesture-paused', () => {
    const cameraButton = document.getElementById('camera-btn');
    if (cameraButton) {
        cameraButton.disabled = false;
        cameraButton.textContent = '重新开启手势控制';
    }
    setStatus('页面切换后摄像头已释放 · 点击重新开启手势');
});

boot();
