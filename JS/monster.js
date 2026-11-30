// --- DOM HELPER ---
const $ = id => document.getElementById(id);
const toggleEls = (els, display) => els.forEach(el => { if(el) el.style.display = display; });
const debounce = (func, wait) => {
    let timeout;
    return (...args) => {
        clearTimeout(timeout);
        timeout = setTimeout(() => func.apply(this, args), wait);
    };
};

const firstInput = $('First_Monster'), secondInput = $('Second_Monster');
const searchInput = $('Search_Monster'), searchInputDof = $('Search_Monster_DOF');
const monsterImage = $('monsterImage'), blurMessage = $('blurMessage'), blurOverlay = $('blurOverlay');
const commonButton = $('common'), rareButton = $('rare'), epicButton = $('epic');
const statBox = $('statsBox'), inputContainer = $('inputContainer'), noMonsterImage = $('noMonsterImage');
const volumeButton = $('volume-button'), loadingSpinner = $('loadingSpinner');
const majorMinorButton = $('majorMinorButton'), tabsContainer = $('tabsContainer');
const costumeButton = $('costumeButton'), dynamicGrid = $('dynamicMonsterGrid');
const openBreedBtn = $('openBreedUI'), openBreedBtnDof = $('openBreedUI_DOF');
const breedSplitView = $('breedSplitView'), closeBreedBtn = $('closeBreedUI');
const sideMenu = $('sideMenu'), iconContainer = $('iconContainer');
let sideMenuB = $('sideMenuButton');
let dofAgeMode = 'young';
let isGridItemProcessing = false;

let date = new Date().getMonth(); 

const GRID_FALLBACK_IMAGE = "images/important/Favicons/mammoticon.png";
let isSideMenuOpen = 0, disableEscape = false, disabledButton = false;
let currentRarity = "", monsterRegistry = [], validBreedingCombos = [], currentMonster = null, imageLoadTimeout;
let preloaderPaused = false, pauseTimeout = null;
const memoryEggCache = {};
const monsterDataCache = new Map();
const eggRequestCache = new Map();
let statsSelectionId = 0;
let preloaderAbortController = null; 

// --- DOF GLOBALS & STATE HELPERS ---
let dofMonsterRegistry = [], dofValidBreedingCombos = [];
const isDOF = () => typeof menuOpen !== 'undefined' && menuOpen === 1;
const getActiveRegistry = () => isDOF() ? dofMonsterRegistry : monsterRegistry;
const getActiveCombos = () => isDOF() ? dofValidBreedingCombos : validBreedingCombos;

const removeAccents = str => str.normalize("NFD").replace(/[\u0300-\u036f]/g, "");

const currentHash = localStorage.getItem('msm_api_hash') || 'main';
// const currentHash = 'local-testing'

let body = document.body; 

const dofAgeToggle = $('dofAgeToggle');

dofAgeToggle?.addEventListener('click', () => {

    if (!isDOF()) return;

    dofAgeMode =
        dofAgeMode === 'young'
            ? 'adult'
            : 'young';

    const currentName =
        monsterImage.getAttribute('data-name') ||
        searchInputDof?.value ||
        searchInput?.value;

    if (currentName) {
        loadMonsterImage(findTrueName(currentName));
    }
});

// Spawn the background worker
const apiWorker = new Worker('JS/msm-worker.js');

// Request Tracking for Async Searches
let searchIdCounter = 0;
const pendingSearches = new Map();

// Listen for messages coming back from the worker
apiWorker.onmessage = (e) => {
    const { action, payload, msgId, matches } = e.data;
    
    if (action === 'READY') {
        // Worker finished the heavy JSON parsing. Save to local variables for synchronous lookups (like isValidMonster)
        monsterRegistry = payload.msmRegistry;
        dofMonsterRegistry = payload.dofRegistry;
        validBreedingCombos = payload.msmCombos;
        dofValidBreedingCombos = payload.dofCombos;
        window.dofCombosData = payload.dofCombosData;
        
        //console.log(`Worker complete: ${monsterRegistry.length} MSM | ${dofMonsterRegistry.length} DOF loaded.`);
        // updateMonsterOfTheDay();
    }
    
    if (action === 'SEARCH_RESULTS') {
        // Resolve the specific search promise that requested this data
        if (pendingSearches.has(msgId)) {
            pendingSearches.get(msgId)(matches);
            pendingSearches.delete(msgId);
        }
    }
};

const SmartImageCache = {
    cacheName: 'msm-dynamic-images-v1',

    async get(url) {
        if (!('caches' in window)) return url;
        const cache = await caches.open(this.cacheName);

        try {
            let cachedResponse = await cache.match(url);
            if (cachedResponse) {
                return cachedResponse;
            }

            const networkResponse = await fetch(url, { mode: 'cors' });
            if (networkResponse.ok) {
                cache.put(url, networkResponse.clone());
            }
            return networkResponse;
        } catch (err) {
            ErrorLogger.log("Cache Fail", err, { url });
            return null;
        }
    }
};
const ErrorLogger = {
    logs: [],
    
    // Call this manually: ErrorLogger.log('API Fetch', error, { monster: 'Mammott' })
    log(context, error, details = {}) {
        this.logs.push({
            Time: new Date().toLocaleTimeString(),
            Context: context,
            Error: error?.message || error || "Unknown Error",
            Details: JSON.stringify(details)
        });
        
        // Keep it lightweight: only store the last 50 errors
        if (this.logs.length > 50) this.logs.shift();
    },
    
    // Type ErrorLogger.table() in console to view
    table() {
        if (this.logs.length === 0) return console.log("%cNo errors! 🎉", "color: lime");
        console.table(this.logs);
    },
    
    clear() {
        this.logs = [];
        console.log("Error table cleared.");
    }
};

// Auto-catch unexpected global crashes
window.addEventListener('error', e => ErrorLogger.log("Global Exception", e.message, { file: e.filename, line: e.lineno }));
window.addEventListener('unhandledrejection', e => ErrorLogger.log("Unhandled Promise", e.reason));

// Replaces the giant fetch function
function buildMonsterRegistry() {
    //console.log("Delegating registry build to background worker...");
    apiWorker.postMessage({ action: 'INIT', data: { currentHash } });
}

// Wrapper to turn postMessage into an awaitable Promise
function runWorkerSearch(data) {
    return new Promise(resolve => {
        const msgId = ++searchIdCounter;
        pendingSearches.set(msgId, resolve);
        apiWorker.postMessage({ action: 'SEARCH', data: { ...data, msgId } });
    });
}

// --- DOF IMAGE HELPERS ---
// --- OPTIMIZED DOF IMAGE HELPER ---
function applyMonsterImage(imgEl, monsterName, type = 'full', forceDof = null) {
    if (!imgEl || !monsterName) return;

    const useDof = forceDof !== null ? forceDof : isDOF();

    if (useDof) {
        // Enforce proper URI encoding for folder paths with spaces (e.g., Flum Ox -> Flum%20Ox)
        const encodedName = encodeURIComponent(monsterName);
        const loc = `../../../MSM-API/MSM-DOF/data/Monsters/${encodedName}`;
        const rem = `https://jsdelivr.net{currentHash}/MSM-DOF/data/Monsters/${encodedName}`;

        let sources = [];

        // Strict mapping that matches your actual storage naming structures precisely
        if (type === 'full') {
            sources = [
                `${loc}/${encodeURIComponent(monsterName + " (Young)")}.png`,
                `${loc}/${encodeURIComponent(monsterName + " (Adult)")}.png`,
                `${loc}/${encodedName}.png`,
                `${rem}/${encodeURIComponent(monsterName + " (Young)")}.png`,
                `${rem}/${encodeURIComponent(monsterName + " (Adult)")}.png`,
                `${rem}/${encodedName}.png`
            ];
        }

        else if (type === 'avatar') {
            // Updated to handle the exact spacing patterns around hyphens
            sources = [
                `${loc}/Young_Avatar_${encodedName}%20-%20young.png`,
                `${loc}/Avatar_${encodedName}%20-%20young.png`,
                `${loc}/Adult_Avatar_${encodedName}%20-%20adult.png`,
                `${loc}/Avatar_${encodedName}.png`,
                `${rem}/Young_Avatar_${encodedName}%20-%20young.png`,
                `${rem}/Avatar_${encodedName}%20-%20young.png`,
                `${rem}/Adult_Avatar_${encodedName}%20-%20adult.png`,
                `${rem}/Avatar_${encodedName}.png`
            ];
        }

        else if (type === 'egg') {
            sources = [
                `${loc}/Young_Egg_${encodedName}.png`,
                `${loc}/Adult_Egg_${encodedName}.png`,
                `${loc}/Egg_${encodedName}.png`,
                `${rem}/Young_Egg_${encodedName}.png`,
                `${rem}/Adult_Egg_${encodedName}.png`,
                `${rem}/Egg_${encodedName}.png`
            ];
        }

        let idx = 0;

        imgEl.onerror = () => {
            idx++;
            if (idx < sources.length) {
                imgEl.src = sources[idx];
            } else {
                imgEl.onerror = null;
                imgEl.src = GRID_FALLBACK_IMAGE; // Drop to default gracefully without hanging
            }
        };

        imgEl.src = sources[0];
    } else {
        // Standard MSM API fallback
        // Fast path: build the URL directly instead of downloading the monster's data.json first
        const urlPromise = typeof MSM.getImageUrl === 'function'
            ? MSM.getImageUrl(monsterName)
            : MSM.get(monsterName).then(m => m && m.imageUrl);
        urlPromise.then(url => {
            if (url) {
                imgEl.decoding = "async";
                imgEl.fetchPriority = "low";
                imgEl.src = url;
            } else {
                imgEl.src = GRID_FALLBACK_IMAGE;
            }
        }).catch(() => {
            imgEl.src = GRID_FALLBACK_IMAGE;
        });
    }
}


const getDofEggHTML = (pName) => {
    if (!pName) {
        return `
            <img
                src="${GRID_FALLBACK_IMAGE}"
                class="combo-egg-icon"
                alt="Unknown Egg"
            >
        `;
    }

    // LOCAL DEVELOPMENT
    if (currentHash === 'local-testing') {
        const localSrc =
            `../../../MSM-API/MSM-DOF/images/monster_eggs/${encodeURIComponent(pName)}.png`;

        return `
            <img
                src="${localSrc}"
                class="combo-egg-icon"
                alt="${pName}"
                onerror="this.onerror=null; this.src='${GRID_FALLBACK_IMAGE}';"
            >
        `;
    }

    // PRODUCTION
    const rem =
        `https://cdn.jsdelivr.net/gh/Gaboom63/MSM-API@${currentHash}/MSM-DOF/data/Monsters/${encodeURIComponent(pName)}`;

    const sources = [
        `${rem}/Adult_Egg_${encodeURIComponent(pName)}.png`,
        `${rem}/Young_Egg_${encodeURIComponent(pName)}.png`,
        `${rem}/Egg_${encodeURIComponent(pName)}.png`
    ];

    return `
        <img
            src="${sources[0]}"
            class="combo-egg-icon"
            alt="${pName}"
            onerror="
                this.onerror=function(){
                    this.src='${sources[1]}';
                    this.onerror=function(){
                        this.src='${sources[2]}';
                        this.onerror=function(){
                            this.src='${GRID_FALLBACK_IMAGE}';
                        };
                    };
                };
            "
        >
    `;
};


async function getMsmEggHTML(eggName) {
    if (!eggName) return `<img src="${GRID_FALLBACK_IMAGE}" class="combo-egg-icon" alt="Unknown Egg">`;
    if (currentHash === 'local-testing') {
        const localSrc = `../../../MSM-API/MSM/images/monster_eggs/${encodeURIComponent(eggName)}.png`;
        return `<img src="${localSrc}" class="combo-egg-icon" alt="${eggName}" onerror="this.onerror=null; this.src='${GRID_FALLBACK_IMAGE}';">`;
    }
    let cached = memoryEggCache[eggName];
    if (!cached) { try { cached = localStorage.getItem(`cached_egg_${eggName}`); } catch {} }
    if (cached && cached !== 'undefined' && cached !== 'null' && !cached.includes('mammoticon')) {
        memoryEggCache[eggName] = cached;
        return `<img src="${cached}" class="combo-egg-icon" alt="${eggName}" onerror="this.onerror=null; this.src='${GRID_FALLBACK_IMAGE}';">`;
    }
    try {
        const key = eggName.toLowerCase();
        let request = eggRequestCache.get(key);
        if (!request) {
            request = (async () => {
                const data = await getCachedMonsterData(eggName);
                const url = data?.eggUrl || data?.image || data?.imageUrl || null;
                if (url && !url.includes('undefined')) {
                    memoryEggCache[eggName] = url;
                    try { localStorage.setItem(`cached_egg_${eggName}`, url); } catch {}
                }
                return url;
            })();
            eggRequestCache.set(key, request);
            request.then(() => { if (eggRequestCache.get(key) === request) eggRequestCache.delete(key); }, () => { if (eggRequestCache.get(key) === request) eggRequestCache.delete(key); });
        }
        const url = await request;
        return `<img src="${url || GRID_FALLBACK_IMAGE}" class="combo-egg-icon" alt="${eggName}" onerror="this.onerror=null; this.src='${GRID_FALLBACK_IMAGE}';">`;
    } catch {
        return `<img src="${GRID_FALLBACK_IMAGE}" class="combo-egg-icon" alt="${eggName}">`;
    }
}

function getCachedMonsterData(name, dof = false) {
    const key = `${dof ? 'dof' : 'msm'}:${String(name).toLowerCase()}`;
    if (!monsterDataCache.has(key)) {
        const request = Promise.resolve().then(() => dof ? MSM.getDofMonster(name) : MSM.get(name));
        monsterDataCache.set(key, request);
        request.catch(() => { if (monsterDataCache.get(key) === request) monsterDataCache.delete(key); });
    }
    return monsterDataCache.get(key);
}

const activeMonsterStore = {
    data: null,
    name: null,
    async get(name) {
        const cleanName = findTrueName(name);
        if (this.name === cleanName && this.data) return this.data;
        
        this.name = cleanName;
        // Fetch from your worker or local cache cleanly in one shot
        this.data = await getCachedMonsterData(cleanName, isDOF());
        return this.data;
    }
};

const findTrueName = input => {
    if (!input) return null;
    const cleanIn = removeAccents(input.trim().toLowerCase());
    const reg = getActiveRegistry();
    
    // Check the pre-computed searchKey instead of running regex loops
    let match = reg.find(obj => obj.searchKey === cleanIn);
    if (!match) match = reg.find(obj => obj.searchKey === `${cleanIn} (major)`);
    if (!match) match = reg.find(obj => obj.searchKey.includes(cleanIn));

    // Return the raw string if found
    return match ? match.raw : input.trim();
};

const toDisplayCase = str => str ? str.toLowerCase().replace(/(?:^|[\s\-\(\)])[a-z]/g, l => l.toUpperCase()) : "";
const normalizeName = name => name ? name.replace(/^(common|rare|epic|legendary)\s+/i, "").trim() : "";

function updateActiveTab() {
    if (!tabsContainer.children.length) {
        [commonButton, rareButton, epicButton].forEach(b => b.classList.remove('active-tab'));
        if (currentRarity === "Common") commonButton.classList.add('active-tab');
        else if (currentRarity === "Rare") rareButton.classList.add('active-tab');
        else if (currentRarity === "Epic") epicButton.classList.add('active-tab');
    }
}

function blur(STATE) {
    if(STATE === "OFF") {
        blurOverlay.style.display = "block"
        requestAnimationFrame(() => blurOverlay.classList.add('active'));
    } else if (STATE === "ON") {
        blurOverlay.style.display = "none"
        requestAnimationFrame(() => blurOverlay.classList.remove('active'));
    } else {
        console.log("ERROR: blur() takes in OFF & ON");
    }
}

function showMonsterUI(isBreedingResult = false) {
    const islandCont = $('island-container');
    
    if (islandCont) {
        islandCont.classList.remove('slide-from-right', 'slide-to-right');
    }

    toggleEls([monsterImage, blurMessage, blurOverlay], 'block');
    requestAnimationFrame(() => blurOverlay.classList.add('active'));
    
    toggleEls([inputContainer, noMonsterImage, sideMenu, islandCont], 'none');

    if (isBreedingResult) {
        // Hide all extra buttons during breed results
        toggleEls([commonButton, rareButton, epicButton, volumeButton, majorMinorButton], 'none');
        Object.assign(tabsContainer.style, { display: 'flex', justifyContent: 'center', gap: '10px' });
    } else {
        toggleEls([volumeButton], 'none');
        Object.assign(tabsContainer.style, { display: 'none' });

        if (!isDOF()) {
            const baseName = monsterImage.getAttribute('data-name');
            
            if (baseName) {
                // --- 1. RARITY BUTTON LOGIC ---
                let checkName = baseName;
                if (checkName.toLowerCase().includes("wubbox")) {
                    checkName = "Wubbox";
                }

                // FIXED: Use checkName here instead of baseName
                const hasRare = isValidMonster(findTrueName(`Rare ${checkName}`));
                const hasEpic = isValidMonster(findTrueName(`Epic ${checkName}`));

                if (hasRare || hasEpic) {
                    commonButton.style.display = 'inline-flex';
                    rareButton.style.display = hasRare ? 'inline-flex' : 'none';
                    epicButton.style.display = hasEpic ? 'inline-flex' : 'none';
                } else {
                    toggleEls([commonButton, rareButton, epicButton], 'none');
                }

                // --- 2. PAIRINORMAL (MAJOR/MINOR) LOGIC ---
                // If the root name contains Major/Minor, show the button and dynamically set its text
                if (baseName.includes('(Major)') || baseName.includes('(Minor)')) {
                    majorMinorButton.style.display = 'inline-flex';
                    majorMinorButton.textContent = baseName.includes('(Major)') ? 'Switch to Minor' : 'Switch to Major';
                } else {
                    majorMinorButton.style.display = 'none';
                }

            } else {
                toggleEls([commonButton, rareButton, epicButton, majorMinorButton], 'none');
            }
        } else {
            toggleEls([commonButton, rareButton, epicButton, majorMinorButton], 'none');
        }
    }
}

document.addEventListener('keydown', e => { 
    if (e.key === "Escape" && !disableEscape) {
        if (isSideMenuOpen) {
            
            // --- FIX: Instantly hide contents so they don't linger during the close animation ---
            toggleEls([$('statsSection'), $('inventorySection'), $('costSection'), $('mainStatBox')], 'none');

            if(typeof hideStatBox === 'function') hideStatBox();
            if($('inventorySection') && $('inventorySection').style.display === 'block' && typeof hideInventoryBox === 'function') hideInventoryBox();
            isSideMenuOpen = 0;
            
        } else if (breedSplitView && breedSplitView.style.display === 'flex') {
            closeSplitView();
        } else if (triptychOverlay && triptychOverlay.classList.contains('active')) {
            // --- NEW: Safely close only the costume triptych if it is open ---
            $('close-triptych-btn').click();
        } else {
            reset();
        }
    }
});

async function costumeErrorHandling(name) {
    if (isDOF()) {
        costumeButton.style.display = 'none';
        return;
    }

    if (!isValidMonster(name)) {
        costumeButton.style.display = 'none'; 
        return;
    }

    try {
        const monster = await MSM.get(name);
        const costumes = monster ? await monster.getCostumes() : [];
        costumeButton.style.display = (!costumes || costumes.length === 0) ? 'none' : 'inline-flex';
    } catch { 
        costumeButton.style.display = 'none'; 
    }
}

function reset() {
    haltPreloaderForUserAction();
    // 1. Conditionally display the correct container based on the active game mode
    if (isDOF()) {
        inputContainer.style.display = 'none';
        if ($('island-container')) $('island-container').style.display = 'flex';
    } else {
        inputContainer.style.display = 'flex';
        if ($('island-container')) $('island-container').style.display = 'none';
    }

    breedSplitView.classList.remove('active'); 
    breedSplitView.style.display = 'none';

    if (triptychOverlay) {
            triptychOverlay.classList.remove('active');
            triptychOverlay.style.display = 'none';
            triptychTrack.innerHTML = '';
            triptychCostumes = [];
            triptychPanels = [];
    }

    toggleEls([monsterImage, blurMessage], 'none');
    sideMenuB.style.display = 'flex';
    blurOverlay.classList.remove('active');
    newsBoard.style.display = 'none';
    
    // --- RESET PRISMATIC BUTTON TEXT ---
    const pBtn = $('prismaticButton');
    if (pBtn) pBtn.textContent = "Cycle Prismatic";
    // ------------------------------------
    
    setTimeout(() => { 
        if (firstInput && !firstInput.classList.contains('expanded-search')) {
            blurOverlay.style.display = 'none'; 
        }
    }, 500);

    if (tabsContainer) { 
        tabsContainer.innerHTML = ''; 
        tabsContainer.style.display = 'none'; 
    }
    
    updateRecentHistoryUI();

    [commonButton, rareButton, epicButton, statBox, noMonsterImage, volumeButton, costumeButton, majorMinorButton, loadingSpinner, $('dofAgeToggle'), $('prismaticButton')]
        .forEach(el => { 
            if (el) { 
                el.style.display = 'none'; 
                el.classList?.remove('active-tab'); 
            } 
        });

    if (searchInput) searchInput.value = "";
    if (firstInput) firstInput.value = "";
    if (secondInput) secondInput.value = "";
    if (typeof searchInputDof !== 'undefined' && searchInputDof) searchInputDof.value = "";
    currentRarity = "";
    
    document.querySelectorAll('.parent-img').forEach(img => { 
        img.style.display = 'none'; 
        img.src = ''; 
        img.classList.remove('breeding-glow-left', 'breeding-glow-right'); 
    });
    
    document.querySelectorAll('.empty-slot').forEach(slot => slot.style.display = 'flex');
    document.querySelectorAll('.split-half h2').forEach((h2, i) => { 
        h2.classList.remove('active-label'); 
        h2.textContent = i === 0 ? 'Parent 1' : 'Parent 2'; 
    });
    
    const badge = document.querySelector('.fusion-badge');
    if (badge) { 
        badge.classList.remove('breeding'); 
        const i = badge.querySelector('i'); 
        if (i) i.className = 'fas fa-plus'; 
    }

    if (firstInput) firstInput.style.opacity = '1';
    if (secondInput) secondInput.style.opacity = '1';
    
    sideMenu.style.display = 'flex';
    
    const recentContainers = [$('recent-discoveries'), $('recent-discoveries-DOF')];
    recentContainers.forEach(el => {
        if (el) el.style.display = 'block';
    });

    closeExpandedInput(); 
    checkInputGlows();

    toggleEls([$('statsSection'), $('inventorySection'), $('costSection'), $('mainStatBox')], 'none');
}

const openBreedHandler = () => { breedSplitView.style.display = 'flex'; requestAnimationFrame(() => breedSplitView.classList.add('active')); };
openBreedBtn.addEventListener('click', openBreedHandler);
if (openBreedBtnDof) openBreedBtnDof.addEventListener('click', openBreedHandler);

closeBreedBtn.addEventListener('click', closeSplitView);

function closeSplitView() {
    if (disabledButton) return;
    closeExpandedInput(); breedSplitView.classList.remove('active');
    setTimeout(() => breedSplitView.style.display = 'none', 400);
}

let activeInput = null, activeOriginalRect = null, activeGrid = null;
const grid1 = $('grid1'), grid2 =$('grid2');

function setupSmoothExpansionAndGrid(inputEl, targetGrid, incRarity = true, animMode = 'full') {
    let selIdx = -1;
    inputEl.addEventListener('focus', () => {

        haltPreloaderForUserAction();
        preloaderPaused = true;

        if (activeInput && activeInput !== inputEl) closeExpandedInput();
        activeInput = inputEl; activeGrid = targetGrid; sideMenuB.style.display = 'none';
        inputEl.closest('.split-half')?.classList.add('searching');
        
        // ---> NEW: STACKING CONTEXT FIX <---
        // This removes the animation lock so the search bar can float on top
        const islandContainer = inputEl.closest('#island-container');
        if (islandContainer) {
            islandContainer.style.animation = 'none';
            islandContainer.classList.remove('slide-from-right', 'slide-to-right');
        }
        // -----------------------------------

        activeOriginalRect = inputEl.getBoundingClientRect();

        Object.assign(inputEl.style, { transition: 'none', position: 'fixed', top: `${activeOriginalRect.top}px`, left: `${activeOriginalRect.left}px`, width: `${activeOriginalRect.width}px`, margin: '0' });
        void inputEl.offsetWidth;
        inputEl.style.transition = 'all 0.5s cubic-bezier(0.25, 1, 0.3, 1)';

        let w, l, t = window.innerHeight * 0.12;
        if (animMode === 'full') {
            w = Math.min(window.innerWidth * 0.9, 1300); l = (window.innerWidth - w) / 2;
            blurOverlay.style.display = 'block'; requestAnimationFrame(() => blurOverlay.classList.add('active'));
        } else {
            const pRect = inputEl.parentElement.getBoundingClientRect();
            w = Math.min(pRect.width * 0.85, 600); l = pRect.left + (pRect.width - w) / 2;
        }

        Object.assign(inputEl.style, { top: `${t}px`, left: `${l}px`, width: `${w}px` });
        inputEl.classList.add('expanded-search'); checkInputGlows();
        targetGrid.classList.add('active'); inputEl.dispatchEvent(new Event('input'));
    });

    inputEl.addEventListener('blur', () => setTimeout(() => { if (!inputEl.classList.contains('expanded-search')) targetGrid.innerHTML = ''; }, 300));

    inputEl.addEventListener('input', debounce(async () => {
        if (activeInput !== inputEl) return;
        selIdx = -1; haltPreloaderForUserAction();
        
        const p = inputEl.parentElement, lbl = p.querySelector('h2'), imgE = p.querySelector('.parent-img'), ph = p.querySelector('.empty-slot');
        if (lbl && imgE && ph) { 
            lbl.classList.remove('active-label'); 
            lbl.textContent = inputEl.id === 'First_Monster' ? 'Parent 1' : 'Parent 2'; 
        }

        const q = removeAccents(inputEl.value.toLowerCase().trim());
        let inputContext = 'main';
        let v1 = null;

        if (inputEl === firstInput) inputContext = 'first';
        else if (inputEl === secondInput) {
            inputContext = 'second';
            v1 = removeAccents(firstInput.value.trim().toLowerCase());
        }

        // Fire the worker and wait for the results (Main thread stays perfectly 60fps)
        const matches = await runWorkerSearch({
            q, inputContext, isDof: isDOF(), incRarity, v1
        });

        if (!q && (inputEl === searchInput || inputEl === searchInputDof)) return targetGrid.innerHTML = '';
        
        targetGrid.innerHTML = '';
        const fragment = document.createDocumentFragment();

        matches.forEach(match => {
            const item = document.createElement('div'); item.className = 'grid-monster-item';
            const safeId = `grid-img-${match.replace(/[^a-zA-Z0-9]/g, '')}`;
            const img = document.createElement('img'); img.id = safeId; img.onerror = () => { img.onerror = null; img.src = GRID_FALLBACK_IMAGE; };
            
            // Format dropdown text cleanly
            const span = document.createElement('span'); span.textContent = toDisplayCase(match);
            item.append(img, span);

            item.addEventListener('click', async () => {
                if (isGridItemProcessing) return; // Prevent overlapping queue locks
                isGridItemProcessing = true;

                try {
                    inputEl.value = toDisplayCase(match); 
                    targetGrid.innerHTML = ''; 
                    targetGrid.classList.remove('active');
                    closeExpandedInput(); 
                    checkInputGlows();
                    
                    const tName = findTrueName(match);

                    if (lbl && imgE && ph) { 
                        lbl.classList.add('active-label'); 
                        lbl.textContent = toDisplayCase(match); 
                        ph.style.display = 'none'; 
                        imgE.style.display = 'block'; 
                        applyMonsterImage(imgE, tName, 'avatar'); 
                    }

                    if (inputEl === searchInput || inputEl === searchInputDof) {
                        currentRarity = /^rare/i.test(tName) ? "Rare" : /^epic/i.test(tName) ? "Epic" : "Common";
                        monsterImage.setAttribute('data-name', normalizeName(tName));
                        tabsContainer.innerHTML = ''; 
                        showMonsterUI(false); 
                        updateActiveTab(); 
                        if (isDOF()) dofAgeMode = 'young';
                        
                        // 1. Apply image immediately (instant)
                        loadMonsterImage(tName);

                        // 2. Fetch monster data ONCE and feed all subsystems in parallel
                        const monsterData = await activeMonsterStore.get(tName);

                        // 3. Fire stats and costumes concurrently without blocking main thread
                        await Promise.allSettled([
                            loadStats(tName, monsterData),
                            costumeErrorHandling(tName, monsterData),
                        ]);
                    } else if (inputEl === firstInput || inputEl === secondInput) {
                        if (inputEl === firstInput && secondInput.value.trim()) {
                            const v2 = secondInput.value.trim().toLowerCase();
                            if (!getActiveCombos().some(c => { const p = c.split('+').map(x=>x.trim().toLowerCase()); return (p[0]===tName.toLowerCase() && p[1]===v2) || (p[1]===tName.toLowerCase() && p[0]===v2); })) {
                                secondInput.value = ''; const p2 = $('grid2').parentElement;
                                p2.querySelector('h2')?.classList.remove('active-label'); p2.querySelector('h2').textContent = 'Parent 2';
                                if (p2.querySelector('.parent-img')) { p2.querySelector('.parent-img').style.display = 'none'; p2.querySelector('.parent-img').src = ''; }
                                if (p2.querySelector('.empty-slot')) p2.querySelector('.empty-slot').style.display = 'flex';
                                if ($('grid2')) { $('grid2').innerHTML = '';$('grid2').classList.remove('active'); }
                                checkInputGlows();
                            }
                        }
                        if (firstInput.value.trim() && secondInput.value.trim()) triggerBreedingAnimation();
                    }
                } finally {
                    isGridItemProcessing = false; // Always unlock when done
                }
            });

            fragment.appendChild(item);
            applyMonsterImage(img, findTrueName(match), 'avatar');
        });
        
        targetGrid.appendChild(fragment);

    }, 150));

    inputEl.addEventListener('keydown', e => {
        const items = targetGrid.querySelectorAll('.grid-monster-item');
        if (!items.length) return;
        if (['ArrowRight', 'ArrowDown'].includes(e.key)) { e.preventDefault(); selIdx = (selIdx + 1) % items.length; updateSel(items); }
        else if (['ArrowLeft', 'ArrowUp'].includes(e.key)) { e.preventDefault(); selIdx = (selIdx - 1 + items.length) % items.length; updateSel(items); }
        else if (e.key === 'Enter' && selIdx >= 0) { e.preventDefault(); items[selIdx].click(); }
    });
    const updateSel = items => { items.forEach(i => i.classList.remove('keyboard-selected')); if (selIdx >= 0) { items[selIdx].classList.add('keyboard-selected'); items[selIdx].scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } };
}

function triggerBreedingAnimation() {
    const badge = document.querySelector('.fusion-badge'), icon = badge.querySelector('i');
    const i1 = $('parent-img-1'), i2 = $('parent-img-2');
    disabledButton = true; firstInput.style.opacity = secondInput.style.opacity = '0';
    grid1?.classList.remove('active'); grid2?.classList.remove('active');
    icon.className = 'fas fa-heart'; badge.classList.add('breeding');
    i1?.classList.add('breeding-glow-left'); i2?.classList.add('breeding-glow-right');

    setTimeout(async () => {
        closeExpandedInput(); breedSplitView.classList.remove('active'); setTimeout(() => breedSplitView.style.display = 'none', 400);
        try { await comboFinder(); } catch { showNoMonsterError(); }
        finally { setTimeout(() => { icon.className = 'fas fa-plus'; badge.classList.remove('breeding'); firstInput.style.opacity = secondInput.style.opacity = '1'; i1?.classList.remove('breeding-glow-left'); i2?.classList.remove('breeding-glow-right'); disableEscape = false; }, 500); }
        disabledButton = false;
    }, 1800);
}

function closeExpandedInput() {
    if (!activeInput) return;
    const cIn = activeInput, cGrid = activeGrid; activeInput = activeGrid = null; cIn.blur();
    cGrid?.classList.remove('active'); cIn.classList.remove('expanded-search');
    cIn.closest('.split-half')?.classList.remove('searching');
    if (activeOriginalRect) Object.assign(cIn.style, { top: activeOriginalRect.top + 'px', left: activeOriginalRect.left + 'px', width: activeOriginalRect.width + 'px' });
    if (cIn === searchInput || cIn === searchInputDof) blurOverlay.classList.remove('active');
    checkInputGlows();
    setTimeout(() => { Object.assign(cIn.style, { transition: '', position: '', top: '', left: '', width: '', margin: '' }); if ((cIn === searchInput || cIn === searchInputDof) && !blurOverlay.classList.contains('active') && monsterImage.style.display !== 'revert') blurOverlay.style.display = 'none'; }, 500);
}

blurOverlay.addEventListener('click', closeExpandedInput);
const checkGlow = el => el.classList.toggle('ready-glow', el.value.trim() && !el.classList.contains('expanded-search'));
function checkInputGlows() { checkGlow(firstInput); checkGlow(secondInput); }

setupSmoothExpansionAndGrid(searchInput, dynamicGrid, true, 'full');
if (searchInputDof) setupSmoothExpansionAndGrid(searchInputDof, dynamicGrid, true, 'full');
setupSmoothExpansionAndGrid(firstInput, grid1, false, 'local');
setupSmoothExpansionAndGrid(secondInput, grid2, false, 'local');

volumeButton?.addEventListener('click', playSound);

// --- TRIPTYCH COSTUME STATE ---
let triptychCostumes = [];
let triptychPanels = [];
let triptychCurrentIndex = 0;
let originalCostumeCount = 0;

const triptychOverlay = $('costume-triptych-overlay');
const triptychTrack = document.querySelector('.triptych-track');
const triptychIndicator = $('triptych-indicator');
const triptychPrev = $('triptych-prev');
const triptychNext = $('triptych-next');

function updateTriptychView() {
    if (triptychPanels.length === 0) return;

    const total = triptychPanels.length;
    const centerIdx = triptychCurrentIndex;
    
    // Calculate wheel positions
    const leftIdx = (centerIdx - 1 + total) % total;
    const rightIdx = (centerIdx + 1) % total;

    // Apply physical classes to trigger the CSS 3D animation
    triptychPanels.forEach((panel, index) => {
        panel.className = 'triptych-panel'; // Reset
        
        if (index === centerIdx) {
            panel.classList.add('center-panel');
        } else if (index === leftIdx) {
            // FIXED: Added 'side-panel' here
            panel.classList.add('side-panel', 'left-panel');
        } else if (index === rightIdx) {
            // FIXED: Added 'side-panel' here
            panel.classList.add('side-panel', 'right-panel');
        } else {
            panel.classList.add('hidden-panel');
        }
    });

    // Handle math for the indicator in case we duplicated arrays for a 2-costume monster
    const realIndex = centerIdx % originalCostumeCount;
    triptychIndicator.textContent = `${realIndex + 1} / ${originalCostumeCount}`;
}

// Navigation Listeners
triptychPrev.addEventListener('click', () => {
    triptychCurrentIndex = (triptychCurrentIndex - 1 + triptychPanels.length) % triptychPanels.length;
    updateTriptychView();
});

triptychNext.addEventListener('click', () => {
    triptychCurrentIndex = (triptychCurrentIndex + 1) % triptychPanels.length;
    updateTriptychView();
});

$('close-triptych-btn').addEventListener('click', () => {
    // Apply the selected costume to the base UI when closing
    if (triptychCostumes.length > 0 && originalCostumeCount > 0) {
        const realIndex = triptychCurrentIndex % originalCostumeCount;
        monsterImage.decoding = "async";
        monsterImage.src = triptychCostumes[realIndex];
    }
    
    triptychOverlay.classList.remove('active');
    setTimeout(() => triptychOverlay.style.display = 'none', 300);
});

// Overwrite the original costume button logic
costumeButton.addEventListener("click", async () => { 
    const baseName = monsterImage.getAttribute('data-name');
    if (!baseName || isDOF()) return;

    // --- FIX: Apply the current rarity back to the base name ---
    let targetName = baseName;
    if (targetName.toLowerCase().includes("wubbox") && (currentRarity === "Common" || currentRarity === "Rare")) {
        targetName = "Wubbox";
    }

    if (currentRarity === "Rare") targetName = `Rare ${targetName}`;
    else if (currentRarity === "Epic") targetName = `Epic ${targetName}`;
    
    const tn = findTrueName(targetName);
    const monster = await MSM.get(tn);
    // -----------------------------------------------------------
    
    if (!monster) return;

    const costumes = await monster.getCostumes();
    if (!costumes || costumes.length === 0) {
        alert("No costumes available!"); 
        return;
    }

    triptychCostumes = [monster.imageUrl, ...costumes];
    originalCostumeCount = triptychCostumes.length;

    // --- NEW: OPEN OVERLAY IMMEDIATELY WITH SPINNER ---
    window.isTriptychLoading = true;      // Locks the egg loader
    preloaderPaused = true;               // Locks the silent preloader
    clearTimeout(pauseTimeout);
    
    // Drop a centered spinner directly into the empty track
    triptychTrack.innerHTML = '<div class="spinner" style="display:block; position:relative; transform:none; top:0; left:0; width:60px; height:60px; border-color:rgba(255,255,255,0.1); border-top-color:#fff;"></div>';
    triptychPrev.style.display = 'none';
    triptychNext.style.display = 'none';
    triptychIndicator.textContent = "Loading...";

    triptychOverlay.style.display = 'flex';
    requestAnimationFrame(() => triptychOverlay.classList.add('active'));

    // Wait for all costume images to download into the browser cache
    await Promise.all(triptychCostumes.map(url => {
        return new Promise(resolve => {
            const img = new Image();
            img.onload = resolve;
            img.onerror = resolve;
            img.src = url;
        });
    }));

    // Unlock the background queues
    window.isTriptychLoading = false;
    pauseTimeout = setTimeout(() => preloaderPaused = false, 1500);
    // --------------------------------------------------

    // If there are exactly 2 costumes, duplicate the array so the 3D wheel math works cleanly
    let renderArray = triptychCostumes;
    if (renderArray.length === 2) {
        renderArray = [...triptychCostumes, ...triptychCostumes];
    }

    // Build the DOM panels fresh for this monster
    triptychTrack.innerHTML = '';
    triptychPanels = [];

    renderArray.forEach((url, idx) => {
        const panel = document.createElement('div');
        panel.className = 'triptych-panel hidden-panel';
        
        const img = document.createElement('img');
        img.src = url;
        panel.appendChild(img);

        // Allow clicking the side panels directly
        panel.addEventListener('click', () => {
            if (panel.classList.contains('left-panel')) triptychPrev.click();
            if (panel.classList.contains('right-panel')) triptychNext.click();
        });

        triptychTrack.appendChild(panel);
        triptychPanels.push(panel);
    });
    
    // Find the currently active image to set the starting index
    const currentSrc = monsterImage.src;
    const foundIndex = triptychCostumes.findIndex(url => currentSrc.includes(url));
    triptychCurrentIndex = foundIndex !== -1 ? foundIndex : 0;

    // Lock navigation buttons if there is only 1 total item
    triptychPrev.style.display = originalCostumeCount === 1 ? 'none' : 'flex';
    triptychNext.style.display = originalCostumeCount === 1 ? 'none' : 'flex';

    updateTriptychView();
});

majorMinorButton.addEventListener("click", () => {
    const b = monsterImage.getAttribute('data-name'); 
    if (!b) return;
    
    let nb = "";
    if (b.includes("(Major)")) nb = b.replace("(Major)", "(Minor)");
    else if (b.includes("(Minor)")) nb = b.replace("(Minor)", "(Major)");
    
    if (nb) {
        let tn = findTrueName(nb); 
        if (!tn || !MSM[tn]) return;
        
        const displayName = toDisplayCase(tn);
        searchInput.value = displayName; 
        if (searchInputDof) searchInputDof.value = displayName;
        
        monsterImage.setAttribute('data-name', tn); 
        
        showMonsterUI(false); 
        loadMonsterImage(tn); 
        setTimeout(() => { 
            loadStats(tn); 
            costumeErrorHandling(tn); 
        }, 50);
    }
});

async function comboFinder() {
    let res = [];
    const p1 = firstInput.value.trim().toLowerCase();
    const p2 = secondInput.value.trim().toLowerCase();

    if (isDOF()) {
        // Use your cached window.dofCombosData instead of calling the external API
        if (window.dofCombosData) {
            // Find matches where either parent 1 or parent 2 matches the combo keys
            res = Object.entries(window.dofCombosData)
                .filter(([comboKey, results]) => {
                    const parents = comboKey.split('+').map(p => p.trim().toLowerCase());
                    return (parents.includes(p1) && parents.includes(p2));
                })
                .map(([_, results]) => results)
                .flat();
        }
    } else {
        // Keep your existing MSM API call
        res = await MSM.twoMonsterCombo(`${p1} + ${p2}`);
    }

    if (!res || !res.length || (typeof res[0] === 'string' && /Invalid|No combination/i.test(res[0]))) return showNoMonsterError();
    
    tabsContainer.innerHTML = '';
    if (res.length > 1) {
        // If multiple results, show tabs
        res.sort((a, b) => b.length - a.length).forEach((m, i) => {
            const b = document.createElement('button'); 
            b.className = `tab-button ${i === 0 ? 'active-tab' : ''}`; 
           
            b.textContent = toDisplayCase(m);
           
            b.addEventListener('click', async () => { 
                Array.from(tabsContainer.children).forEach(c => c.classList.remove('active-tab')); 
                b.classList.add('active-tab'); 
                loadFromTab(m); 
                await costumeErrorHandling(m); 
            });
            tabsContainer.appendChild(b);
        });
        showMonsterUI(true); 
        loadFromTab(res[0]); 
        await costumeErrorHandling(res[0]);
    } else {
        const tn = findTrueName(res[0]);
        currentRarity = /^rare/i.test(tn) ? "Rare" : /^epic/i.test(tn) ? "Epic" : "Common";
        searchInput.value = tn; 
        if (searchInputDof) searchInputDof.value = tn;
        monsterImage.setAttribute('data-name', normalizeName(tn));
        showMonsterUI(false); 
        updateActiveTab(); 
        loadMonsterImage(tn); 
        loadStats(tn); 
        await costumeErrorHandling(tn);
    }
}

function loadFromTab(name) {
    haltPreloaderForUserAction();
    const tn = findTrueName(name);
    saveToHistory(tn);
    
    // Force Title Case for the search boxes
    const displayName = toDisplayCase(tn);
    searchInput.value = displayName;
    if (searchInputDof) searchInputDof.value = displayName;

    currentRarity = /^rare/i.test(tn) ? "Rare" : /^epic/i.test(tn) ? "Epic" : "Common";

    monsterImage.setAttribute('data-name', normalizeName(tn));
    showMonsterUI(true);

    if (isDOF()) {
        dofAgeMode = 'young';
    }

    loadMonsterImage(tn);
    loadStats(tn);
}

async function loadStats(name) {
    const selectionId = ++statsSelectionId;
    const isCurrentSelection = () => selectionId === statsSelectionId;
    const tn = findTrueName(name || searchInput.value.trim());
    if (!tn || !isValidMonster(tn)) return showNoMonsterError();


    saveToHistory(tn);

    noMonsterImage.style.display = 'none';
    statBox.style.display = 'flex';
    statBox.style.pointerEvents = 'none';

    // Desktop/Web version loading state
    statBox.innerHTML = `
        <div class="stats-left-column">
            <div class="stats-bubble" style="min-height:120px;display:flex;justify-content:center;align-items:center;">
                <div class="spinner" style="display:block;"></div>
            </div>
            <div class="stats-bubble" style="min-height:120px;display:flex;justify-content:center;align-items:center;">
                <div class="spinner" style="display:block;"></div>
            </div>
        </div>
        <div class="stats-bubble" id="breeding-combo-container" style="display:flex;justify-content:center;align-items:center;">
            <div class="combo-loader-frame">Loading...</div>
        </div>
    `;

    try {
        const dofMode = isDOF();
        const m = await getCachedMonsterData(tn, dofMode);
        if (!isCurrentSelection()) return;
        if (!m) throw new Error("Monster not found");

        let times = { Standard: "Unknown" }, combos = [], elements = [];

        if (isDOF()) {
            toggleEls([commonButton, rareButton, epicButton, costumeButton, majorMinorButton], 'none');
            times = await m.getBreedingTime();
            if (window.dofCombosData) {
                combos = Object.entries(window.dofCombosData)
                    .filter(([k, v]) => v.map(x => x.toLowerCase()).includes(tn.toLowerCase()))
                    .map(([k]) => k);
            }
            const baseM = await getCachedMonsterData(tn, false).catch(() => null);
            if (!isCurrentSelection()) return;
            elements = baseM?.getElementImages ? await baseM.getElementImages() : [];
            if (!isCurrentSelection()) return;
        } else {
            const fetchWRetry = async (retries = 3) => {
                for (let i = 1; i <= retries; i++) {
                    try { return await Promise.all([m.getBreedingTime(), m.getBreedingCombos?.() || [], m.getElementImages()]); } 
                    catch (e) { if (i === retries) throw e; await new Promise(r => setTimeout(r, 100)); }
                }
            };
            [times, combos, elements] = await fetchWRetry();
            if (!isCurrentSelection()) return;
        }

        const hasTime = times?.Standard && times.Standard !== "Unknown";
        const hasCombos = combos?.length > 0;
        const hasPrismatics = isDOF() && m.prismatics && m.prismatics.length > 0;
        const displayName = (isDOF() || currentRarity !== "Common") ? toDisplayCase(tn) : `${toDisplayCase(tn)}`;
        
        // --- 🆕 INVENTORY CHECK & HTML GENERATION ---
        let inventoryHTML = '';
        let isLargeInventory = false; // Tracking size for layout swaps
        
        let invData = m.inventory || m['Wublin Inventory'] || m['Celestial Inventory'] || m['Wubbox Inventory'];
        
        if (!invData) {
            const raw = m.data || m.rawData || m._data || m.raw || m.json || {};
            invData = raw.inventory || raw['Wublin Inventory'] || raw['Celestial Inventory'] || raw['Wubbox Inventory'];
        }

       if (!invData && !isDOF()) {
           try {
               const fallbackBase = currentHash === 'local-testing'
                   ? '../../../MSM-API/MSM/data/Monsters'
                   : `https://cdn.jsdelivr.net/gh/Gaboom63/MSM-API@${currentHash}/MSM/data/Monsters`;

               const fallbackUrl = `${fallbackBase}/${encodeURIComponent(tn)}/data.json`;

               const res = await fetch(fallbackUrl);
               if (!isCurrentSelection()) return;
               if (res.ok) {
                   const rawJson = await res.json();
                   if (!isCurrentSelection()) return;
                   invData = rawJson.inventory
                       || rawJson['Wublin Inventory']
                       || rawJson['Celestial Inventory']
                       || rawJson['Wubbox Inventory'];
               }
           } catch (e) {
               console.warn("Raw JSON fetch fallback failed:", e);
           }
       }

        
        if (invData && invData.Inventory) {
            isLargeInventory = Object.keys(invData.Inventory).length > 9;

            // 1. Render instantly (Synchronous mapping)
            const eggChips = Object.entries(invData.Inventory).map(([eggName, count]) => {
                let imgUrl = memoryEggCache[eggName]; 
                
                if (eggName.toLowerCase() === 'flex') {
                    imgUrl = 'images/important/Flex-egg.jpg'; 
                } else if (!imgUrl) {
                    imgUrl = localStorage.getItem(`cached_egg_${eggName}`);
                    // Ensure valid cached URL exists
                    if (imgUrl && imgUrl !== 'undefined' && imgUrl !== 'null' && !imgUrl.includes('mammoticon')) {
                        memoryEggCache[eggName] = imgUrl;
                    } else {
                        imgUrl = null; // Forces background fetch
                    }
                }
                
                const finalSrc = imgUrl || 'images/important/mammoticon.png';
                const fetchAttr = !imgUrl ? `data-missing-egg="${eggName}"` : '';

                return `
                    <div class="inventory-egg-chip" style="width: 60px; margin-bottom: 8px;">
                        <span class="inventory-egg-badge" style="font-size:12px;">x${count}</span>
                        <img src="${finalSrc}" ${fetchAttr} class="inventory-egg-sprite-render" style="width:45px; height:45px;" onerror="this.src='images/important/mammoticon.png'">
                        <span class="inventory-egg-label-text" style="font-size:10px;">${eggName}</span>
                    </div>
                `;
            });
            
            inventoryHTML = `
                <div class="stats-bubble" style="${isLargeInventory ? 'flex: 1 1 auto; max-width: 450px;' : ''}">
                    <span class="label-text"><i class="fas fa-box-open"></i> Required Inventory</span>
                    <div class="inventory-items-container-box" style="border-radius:12px; margin-top:8px; padding:15px; display:flex; flex-wrap:wrap; justify-content:center; gap:10px; background: rgba(0,0,0,0.25);">
                        ${eggChips.join('')}
                    </div>
                    <div style="display:flex; justify-content:space-between; margin-top:12px; font-size:11px; color:rgba(255,255,255,0.7); font-weight:bold; border-top:1px solid rgba(255,255,255,0.1); padding-top:10px;">
                        <span><i class="fas fa-egg"></i> Total: ${invData['Total Eggs'] || Object.values(invData.Inventory).reduce((a,b)=>a+b,0)}</span>
                        <span><i class="fas fa-hourglass-half"></i> ${invData['Time Limit'] || 'None'}</span>
                    </div>
                </div>
            `;
        }
        // ----------------------------------------------

        // --- Prismatic Button Logic ---
        const pBtn = $('prismaticButton');
        if (pBtn) {
            if (hasPrismatics) {
                pBtn.style.display = 'inline-flex';
                let currentIndex = -1;
                
                pBtn.onclick = () => {
                    currentIndex++;
                    if (currentIndex >= m.prismatics.length) {
                        currentIndex = -1;
                        const suffix = dofAgeMode === 'adult' ? ' (Adult).png' : ' (Young).png';
                        monsterImage.src = `${MSM.getDofBaseUrl()}${encodeURIComponent(m.name)}/${encodeURIComponent(m.name + suffix)}`;
                        pBtn.textContent = "Cycle Prismatic";
                    } else {
                        const p = m.prismatics[currentIndex];
                        monsterImage.src = `${MSM.getDofBaseUrl()}${encodeURIComponent(m.name)}/${p.Image}`;
                        pBtn.textContent = `Prismatic: ${p.Color}`;
                    }
                };
            } else {
                pBtn.style.display = 'none';
            }
        }

        // --- DYNAMIC DESKTOP LAYOUT SHIFT ---
        let leftColumnExtra = '';
        let rightColumnContent = '';

        if (inventoryHTML) {
            if (isLargeInventory) {
                // PUSH: Added height: max-content so it doesn't stretch vertically, fixed 1100% typo to 100%
                leftColumnExtra = '<div class="stats-bubble" id="breeding-combo-container" style="margin: 10px 0 0 0 !important; width: 100%; box-sizing: border-box; height: max-content; margin-bottom: auto;"></div>';
                rightColumnContent = `<div style="margin-left: 20px; flex: 1 1 auto;">${inventoryHTML}</div>`;
            } else {
                leftColumnExtra = inventoryHTML;
                rightColumnContent = '<div class="stats-bubble" id="breeding-combo-container" style="height: max-content; margin-bottom: auto;"></div>';
            }
        } else {
            // Standard Monster Setup
            leftColumnExtra = `
                <div class="stats-bubble layout-hatch-time" style="height: max-content; margin-bottom: auto; position: relative; z-index: 10; transform: translateZ(0); transition: none !important;">
                    <span class="label-text"><i class="fas fa-clock"></i> Breeding Time</span>
                    <div class="hatch-time-split-container">
                        <div class="hatch-card default-tier" style="${isDOF() ? 'width: 100%;' : ''}">
                            <div class="hatch-badge"><i class="fas fa-hourglass-start"></i></div>
                            <div class="hatch-data-labels">
                                <span class="hatch-tier-title">${isDOF() ? 'Breeding Time' : 'Standard'}</span>
                                <p class="hatch-time-string">${hasTime ? times.Standard : "Unknown"}</p>
                            </div>
                        </div>
                        ${(!isDOF() && times?.Enhanced) ? `
                        <div class="hatch-card enhanced-tier">
                            <div class="hatch-badge"><i class="fas fa-bolt"></i></div>
                            <div class="hatch-data-labels">
                                <span class="hatch-tier-title">Enhanced</span>
                                <p class="hatch-time-string">${times.Enhanced}</p>
                            </div>
                        </div>` : ''}
                    </div>
                </div>
            `;
            rightColumnContent = '<div class="stats-bubble" id="breeding-combo-container"></div>';
        }

        // BUILD THE DESKTOP UI
        statBox.innerHTML = `
            <div class="stats-left-column" style="flex: 0 0 350px; height: max-content; display: flex; flex-direction: column;">
                <div class="stats-bubble">
                    <span class="label-text"><i class="fas fa-dna"></i> Monster Name</span>
                    <h3>${displayName}</h3>
                </div>
                <div class="stats-bubble">
                    <span class="label-text"><i class="fas fa-atom"></i> Elements</span>
                    <div class="elements-display">
                        ${elements.length ? elements.map(e => `<img src="${e.image}" class="element-icon" title="${e.name}">`).join("") : 'No Elements'}
                    </div>
                </div>
                ${leftColumnExtra}
            </div>
            ${isLargeInventory ? rightColumnContent : `<div style="flex: 1 1 auto; margin-left: 20px;">${rightColumnContent}</div>`}
        `;
        // Render combos asynchronously: core stats do not wait for egg API calls.
        (async () => {
            const comboBox = $('breeding-combo-container');
            if (!comboBox || !isCurrentSelection()) return;
            if (!hasCombos) {
                comboBox.innerHTML = `<span class="label-text"><i class="fas fa-heart"></i> Breeding Combo</span><p style="text-align:center; padding-top: 20px;">• Special Combination Required</p>`;
                return;
            }
            comboBox.innerHTML = `<span class="label-text"><i class="fas fa-heart"></i> Breeding Combo</span><div class="combo-matrix-display-box"><span class="combo-loader-frame">Loading combinations…</span></div>`;
            const rows = await Promise.all(combos.map(async c => {
                const ps = c.split(/\s\+\s|\sand\s/i).map(p => p.trim());
                if (ps.length >= 2) {
                    const chips = await Promise.all(ps.map(async p => `
                        <div class="combo-parent-chip">
                            ${dofMode ? getDofEggHTML(p) : await getMsmEggHTML(p)}
                            <span class="combo-parent-name">${p}</span>
                        </div>`));
                    return `<div class="combo-row-item">${chips.join('<div class="combo-operator-plus"><i class="fas fa-plus"></i></div>')}</div>`;
                }
                return `<div class="combo-row-item-raw">• ${c}</div>`;
            }));
            if (!isCurrentSelection()) return;
            const liveBox = $('breeding-combo-container');
            if (liveBox) liveBox.innerHTML = `<span class="label-text"><i class="fas fa-heart"></i> Breeding Combo</span><div class="combo-matrix-display-box">${rows.join("")}</div>`;
        })().catch(err => console.warn('Breeding combo rendering failed:', err));

        dynamicSoundIcon(m);

    } catch (e) {
        if (!isCurrentSelection()) return;
        console.error(e);
        showNoMonsterError();
    }

    if (!isCurrentSelection()) return;
    setTimeout(() => { if (isCurrentSelection() && statBox) statBox.style.pointerEvents = ''; }, 0);

    // Defer secondary inventory egg lookups entirely so the main stats box renders instantly
    const loadMissingEggsAsync = async () => {
        const missingEggs = Array.from(statBox.querySelectorAll('[data-missing-egg]'));
        if (missingEggs.length === 0) return;

        const batchSize = 4;
        for (let i = 0; i < missingEggs.length; i += batchSize) {
            if (!isCurrentSelection()) return;
            while (window.isTriptychLoading) {
                await new Promise(r => setTimeout(r, 200));
            }

            const currentBatch = missingEggs.slice(i, i + batchSize);
            await Promise.all(currentBatch.map(async imgEl => {
                const eggName = imgEl.getAttribute('data-missing-egg');
                try {
                    const trueEName = typeof findTrueName === 'function' ? findTrueName(eggName) || eggName : eggName;
                    const eggData = await getCachedMonsterData(trueEName).catch(() => null);
                    const fetchedUrl = eggData?.eggUrl || eggData?.image || eggData?.imageUrl;
                    
                    if (fetchedUrl && !fetchedUrl.includes('undefined') && isCurrentSelection() && imgEl.isConnected) {
                        try { localStorage.setItem(`cached_egg_${eggName}`, fetchedUrl); } catch {}
                        memoryEggCache[eggName] = fetchedUrl;
                        imgEl.src = fetchedUrl;
                    }
                } catch (e) {}
            }));
        }
    };

    if (window.requestIdleCallback) {
        window.requestIdleCallback(loadMissingEggsAsync);
    } else {
        setTimeout(loadMissingEggsAsync, 100);
    }
}

function showNoMonsterError() {
    if (statBox) statBox.style.pointerEvents = '';

    toggleEls([
        monsterImage,
        blurMessage,
        loadingSpinner,
        commonButton,
        rareButton,
        epicButton,
        statBox,
        volumeButton,
        majorMinorButton,
        costumeButton,
        $('dofAgeToggle'),
        $('prismaticButton') // Added this
    ], 'none');

    if (tabsContainer) {
        tabsContainer.innerHTML = '';
        tabsContainer.style.display = 'none';
    }

    noMonsterImage.style.display = 'revert';
    noMonsterImage.src = `images/important/Nomonsterfound.png`;
}

async function playSound() { 
    if (isDOF()) return;

    // Grab the name from the search input, or fall back to the currently active image
    const r = searchInput?.value.trim() || monsterImage?.getAttribute('data-name'); 
    if (!r) return;

    try { 
        const tn = findTrueName(r);
        if (!tn) return;

        const m = await MSM.get(tn);
        if (m && typeof m.playSound === 'function') {
            await m.playSound(); 
        }
    } catch (err) {
        console.warn(`[MSM Sound] Playback failed for: ${r}`, err);
    } 
}

function haltPreloaderForUserAction() { 
    preloaderPaused = true; 
    clearTimeout(pauseTimeout); 
    
    // Immediately abort any active background preloader fetches
    if (preloaderAbortController) {
        preloaderAbortController.abort();
        preloaderAbortController = null;
    }
    
    // Give the user plenty of breathing room (15 seconds) before background preloading resumes
    pauseTimeout = setTimeout(() => {
        preloaderPaused = false;
        preloaderAbortController = new AbortController(); // Fresh controller for next batch
    }, 15000); 
}


function requestPriority(n) { preloaderPaused = true; clearTimeout(pauseTimeout); pauseTimeout = setTimeout(() => preloaderPaused = false, 3000); loadMonsterImage(n); loadStats(n); costumeErrorHandling(n); }

function silentlyPreloadImages() {
    if (!window.MSM || !getActiveRegistry()?.length) {
        return setTimeout(silentlyPreloadImages, 1000);
    }
    
    const reg = getActiveRegistry();
    let index = 0;

    // Ensure initial controller exists
    if (!preloaderAbortController) {
        preloaderAbortController = new AbortController();
    }

    const preloadNextBatch = async () => {
        if (preloaderPaused) {
            return setTimeout(preloadNextBatch, 3000);
        }

        const currentSignal = preloaderAbortController.signal;
        if (currentSignal.aborted) {
            // Wait until unpaused and a new controller is assigned
            return setTimeout(preloadNextBatch, 2000);
        }

        const item = reg[index];
        index++;

        if (item) {
            try {
                const trueName = findTrueName(item.raw);
                const imgUrl = typeof MSM.getImageUrl === 'function'
                    ? await MSM.getImageUrl(trueName, { verify: false })
                    : (await MSM[trueName])?.imageUrl;

                if (imgUrl && !currentSignal.aborted) {
                    await fetch(imgUrl, {
                        signal: currentSignal,
                        priority: 'low',
                        cache: 'force-cache'
                    }).catch(() => {});
                }
            } catch {}
        }

        if (index < reg.length && !currentSignal.aborted) {
            setTimeout(preloadNextBatch, 250);
        } else if (index >= reg.length) {
            index = 0; // Loop or finish
            setTimeout(preloadNextBatch, 5000);
        }
    };

    setTimeout(preloadNextBatch, 1500);
}

silentlyPreloadImages();

function createParticles() {
    const c = $('particles-container'), s = ['♪', '♫', '♩', '♬', '✧', '⋆'];
    if (c) setInterval(() => { const e = document.createElement('div'); e.className = 'particle'; e.textContent = s[Math.floor(Math.random() * s.length)]; Object.assign(e.style, { left: Math.random() * 100 + 'vw', fontSize: (Math.random() * 15 + 15) + 'px', animationDuration: (Math.random() * 5 + 7) + 's' }); c.appendChild(e); setTimeout(() => e.remove(), 12000); }, 1500);
} createParticles();

const randomComboHandler = () => {
    const combos = getActiveCombos();
    if (!combos.length) return; disableEscape = true;
    const [m1, m2] = combos[Math.floor(Math.random() * combos.length)].split("+").map(s => findTrueName(s.trim()) || toDisplayCase(s.trim()));
    firstInput.value = m1; secondInput.value = m2; breedSplitView.style.display = 'flex'; requestAnimationFrame(() => breedSplitView.classList.add('active'));
    
    const setSide = (n, num) => { const l = $(`grid${num}`).parentElement.querySelector('h2'), i = $(`parent-img-${num}`), s = $(`placeholder-${num}`); if(l&&i&&s) { l.textContent = n; l.classList.add('active-label'); i.style.display = 'block'; s.style.display = 'none'; applyMonsterImage(i, findTrueName(n), 'avatar'); }};
    setSide(m1, 1); setSide(m2, 2);

    setTimeout(() => {
        const b = document.querySelector('.fusion-badge'), i = b.querySelector('i'); firstInput.style.opacity = secondInput.style.opacity = '0';
        i.className = 'fas fa-heart'; b.classList.add('breeding'); $('parent-img-1')?.classList.add('breeding-glow-left'); $('parent-img-2')?.classList.add('breeding-glow-right');
        setTimeout(async () => {
            closeSplitView(); try { await comboFinder(); } catch { showNoMonsterError(); }
            finally { setTimeout(() => { i.className = 'fas fa-plus'; b.classList.remove('breeding'); firstInput.style.opacity = secondInput.style.opacity = '1'; $('parent-img-1')?.classList.remove('breeding-glow-left'); $('parent-img-2')?.classList.remove('breeding-glow-right'); disableEscape = false; }, 500); }
        }, 1800);
    }, 1500);
};

$('randomComboBtn')?.addEventListener('click', randomComboHandler);
if ($('randomComboBtn_DOF')) $('randomComboBtn_DOF').addEventListener('click', randomComboHandler);

function saveToHistory(n) {
    const tn = findTrueName(n); if (!tn) return;
    // Determine which storage key to use based on the current game mode
    const storageKey = isDOF() ? 'dofRecentHistory' : 'msmRecentHistory';
    
    let h = (JSON.parse(localStorage.getItem(storageKey)) || []).filter(x => x !== tn);
    h.push(tn); 
    while(h.length > 3) h.shift(); 
    localStorage.setItem(storageKey, JSON.stringify(h)); 
    
    updateRecentHistoryUI();
}

function updateRecentHistoryUI() {
    //console.log("Updating Recent History UI...");
    const renderGrid = (g, historyArray, isDof = false) => {
        if (!g) {
            console.warn("Grid element not found!");
            return;
        }
        if (!historyArray.length) {
            //console.log("History array is empty.");
            g.innerHTML = '<span style="color:rgba(255,255,255,0.4);font-size:14px;font-style:italic;">No monsters discovered yet...</span>';
            return;
        }
        
        g.innerHTML = '';
        historyArray.forEach(n => {
            const i = document.createElement('img'); 
            i.className = 'recent-avatar'; 
            i.id = `history-img-${isDof ? 'dof-' : ''}${n.replace(/[^a-zA-Z0-9]/g, '')}`; 
            i.title = n;
            
            i.onload = () => i.classList.add('loaded'); 
            i.onerror = () => { 
                console.warn(`Failed to load recent avatar: ${n}`);
                i.onerror = null; 
                i.src = GRID_FALLBACK_IMAGE; 
            };
            
            i.addEventListener('click', () => { 
                searchInput.value = n; 
                if (searchInputDof) searchInputDof.value = n;
                const tn = findTrueName(n); 
                currentRarity = /^rare/i.test(tn) ? "Rare" : /^epic/i.test(tn) ? "Epic" : "Common"; 
                monsterImage.setAttribute('data-name', normalizeName(tn)); 
                tabsContainer.innerHTML = ''; 
                showMonsterUI(false); 
                updateActiveTab();
                if (isDOF()) { dofAgeMode = 'young'; } 
                loadMonsterImage(tn); 
                costumeErrorHandling(tn); 
                loadStats(tn); 
            });
            
            g.appendChild(i); 
            // Pass the 'isDof' flag explicitly
            applyMonsterImage(i, n, 'avatar', isDof); 
        });
    };
    
    const msmHistory = JSON.parse(localStorage.getItem('msmRecentHistory')) || [];
    const dofHistory = JSON.parse(localStorage.getItem('dofRecentHistory')) || [];
    
    //console.log(`Rendering ${msmHistory.length} MSM items and ${dofHistory.length} DOF items.`);
    renderGrid($('recent-grid'), msmHistory, false);
    renderGrid($('recent-grid-DOF'), dofHistory, true);
}

function dynamicSoundIcon(monster) {
    // Hide completely if in DOF mode or if monster data is missing
    if (isDOF() || !monster) {
        if (volumeButton) volumeButton.style.display = 'none';
        return;
    }
    
    // Check if sounds array has at least one valid audio file
    const hasSound = Array.isArray(monster.sounds) && monster.sounds.length > 0;
    if (volumeButton) {
        volumeButton.style.display = hasSound ? 'inline-flex' : 'none';
    }
}

async function handleRaritySwitch(r) {
    const b = monsterImage.getAttribute('data-name'); 
    if (!b) return;
    
    let baseName = b.replace(/^(Rare|Epic)\s+/i, '').trim();
    
    // --- NEW WUBBOX FIX ---
    // If we are switching back to Common or Rare from an Epic Wubbox (which has an island name), 
    // we must strip the island name so it resolves correctly to the universal Wubbox.
    if (baseName.toLowerCase().includes("wubbox") && (r === "Common" || r === "Rare")) {
        baseName = "Wubbox";
    }
    // ----------------------
    
    const targetName = r === "Common" ? baseName : `${r} ${baseName}`;
    const tn = findTrueName(targetName);
    
    if (!isValidMonster(tn)) return; 

    const displayName = toDisplayCase(tn);
    searchInput.value = displayName; 
    if (searchInputDof) searchInputDof.value = displayName;
    
    currentRarity = r; 
    showMonsterUI(false); 
    updateActiveTab(); 
    loadMonsterImage(tn); 
    setTimeout(() => { loadStats(tn); costumeErrorHandling(tn); }, 50);
}

commonButton.addEventListener("click", () => handleRaritySwitch("Common")); rareButton.addEventListener("click", () => handleRaritySwitch("Rare")); epicButton.addEventListener("click", () => handleRaritySwitch("Epic"));

function isValidMonster(n) {
    if (!n) return false;
    const cleanInput = removeAccents(n.toLowerCase().trim());
    return getActiveRegistry().some(obj => obj.searchKey === cleanInput);
}

function loadMonsterImage(name, retries = 2) {
    if (!name) return;

    haltPreloaderForUserAction();

    const id = Date.now();
    monsterImage.dataset.loadId = id;

    monsterImage.classList.remove('animate-enter');
    monsterImage.style.opacity = '0';

    if (loadingSpinner) loadingSpinner.style.display = 'block';

    clearTimeout(imageLoadTimeout);

    if (!isValidMonster(name)) return showNoMonsterError();

    const clean = () => {
        if (monsterImage.dataset.loadId == id) {
            if (loadingSpinner) loadingSpinner.style.display = 'none';

            clearTimeout(imageLoadTimeout);

            monsterImage.style.maxHeight = '350px';
            monsterImage.style.objectFit = 'contain';
            monsterImage.style.transform = 'none';

            monsterImage.style.opacity = '1';
            monsterImage.classList.add('animate-enter');
        }
    };

    monsterImage.onload = clean;

    if (isDOF()) {

        const ageToggleBtn = $('dofAgeToggle');

        if (ageToggleBtn) {
            ageToggleBtn.style.display = 'inline-flex';

            if (dofAgeMode === 'young') {
                ageToggleBtn.textContent = 'Switch To Adult';
            } else {
                ageToggleBtn.textContent = 'Switch To Baby';
            }
        }

        const loc = `../MSM-API/MSM-DOF/data/Monsters/${name}`;
        const rem = `https://cdn.jsdelivr.net/gh/Gaboom63/MSM-API@${currentHash}/MSM-DOF/data/Monsters/${name}`;

        let sources;

        if (dofAgeMode === 'young') {
            sources = [
                `${loc}/${name} (Young).png`,
                `${loc}/${name} (Adult).png`,
                `${loc}/${name}.png`,

                `${rem}/${name} (Young).png`,
                `${rem}/${name} (Adult).png`,
                `${rem}/${name}.png`
            ];
        } else {
            sources = [
                `${loc}/${name} (Adult).png`,
                `${loc}/${name} (Young).png`,
                `${loc}/${name}.png`,

                `${rem}/${name} (Adult).png`,
                `${rem}/${name} (Young).png`,
                `${rem}/${name}.png`
            ];
        }

        let idx = 0;

        monsterImage.onerror = () => {
            idx++;

            if (monsterImage.dataset.loadId == id) {
                if (idx < sources.length) {
                    monsterImage.src = sources[idx];
                } else {
                    monsterImage.onerror = null;
                    monsterImage.src = GRID_FALLBACK_IMAGE;
                    clean();
                }
            }
        };

        monsterImage.src = sources[0];

    } else {

        const ageToggleBtn = $('dofAgeToggle');
        if (ageToggleBtn) ageToggleBtn.style.display = 'none';

        monsterImage.onerror = () => {
            if (monsterImage.dataset.loadId == id) {
                if (retries > 0) {
                    setTimeout(() => loadMonsterImage(name, retries - 1), 300);
                } else {
                    monsterImage.onerror = null;
                    monsterImage.src = GRID_FALLBACK_IMAGE;
                    clean();
                }
            }
        };

        imageLoadTimeout = setTimeout(() => {
            if (monsterImage.dataset.loadId == id) {
                monsterImage.onerror = null;
                monsterImage.src = GRID_FALLBACK_IMAGE;
                clean();
            }
        }, 10000);

        try {
            currentMonster = MSM[name];
            MSM[name].resetCostumes();

            monsterImage.fetchPriority = "high";
            monsterImage.decoding = "async"; // "sync" blocks the main thread while the image decodes

            if (typeof MSM.getImageUrl === 'function') {
                // Don't wait for data.json + databases just to learn a URL we can build directly
                MSM.getImageUrl(name).then(url => {
                    if (url && monsterImage.dataset.loadId == id) monsterImage.src = url;
                });
            } else {
                MSM[name].loadImage("monsterImage");
            }
        } catch {
            if (monsterImage.dataset.loadId == id) {
                monsterImage.onerror = null;
                monsterImage.src = GRID_FALLBACK_IMAGE;
                clean();
            }
        }
    }
}

// 1. Array with embedded UI color themes
const background = [
    {
        eventName: "Crescendo Moon",
        img: "CSS/images/backgrounds/Crescendo Moon Sky.jpg",
        startMonth: 0, startWednesday: 2, endMonth: 1, endWednesday: 2,
        colors: {
            '--pure-pink': '#e11d48', // Crimson Red
            '--pure-pink-hover': '#be123c',
            '--pink-glass': 'rgba(60, 10, 20, 0.85)',
            '--pink-glass-hover': 'rgba(80, 15, 30, 0.95)',
            '--delicate-border': 'rgba(225, 29, 72, 0.6)',
            '--main-red': 'rgb(225, 29, 72)'
        }
    },
    {
        eventName: "Season of Love",
        img: "CSS/images/backgrounds/Season of Love Sky.jpg",
        startMonth: 0, startWednesday: 4, endMonth: 1, endWednesday: 4,
        colors: {
            '--pure-pink': '#f43f5e', // Valentine Rose
            '--pure-pink-hover': '#e11d48',
            '--pink-glass': 'rgba(70, 15, 35, 0.85)',
            '--pink-glass-hover': 'rgba(90, 20, 45, 0.95)',
            '--delicate-border': 'rgba(244, 63, 94, 0.6)',
            '--main-red': 'rgb(244, 63, 94)'
        }
    },
    {
        eventName: "Cloverspell",
        img: "CSS/images/backgrounds/Cloverspell Sky.jpg",
        startMonth: 2, startWednesday: 1, endMonth: 2, endWednesday: 3,
        colors: {
            '--pure-pink': '#10b981', // Shamrock Emerald
            '--pure-pink-hover': '#059669',
            '--pink-glass': 'rgba(10, 50, 30, 0.85)',
            '--pink-glass-hover': 'rgba(15, 70, 40, 0.95)',
            '--delicate-border': 'rgba(16, 185, 129, 0.6)',
            '--main-red': 'rgb(16, 185, 129)'
        }
    },
    {
        eventName: "Eggs-Travaganza",
        img: "CSS/images/backgrounds/Eggs-Travaganza Sky.jpg",
        startMonth: 2, startWednesday: 4, endMonth: 3, endWednesday: 2,
        colors: {
            '--pure-pink': '#38bdf8', // Easter Water Teal
            '--pure-pink-hover': '#0ea5e9',
            '--pink-glass': 'rgba(15, 45, 60, 0.85)',
            '--pink-glass-hover': 'rgba(20, 60, 80, 0.95)',
            '--delicate-border': 'rgba(56, 189, 248, 0.6)',
            '--main-red': 'rgb(56, 189, 248)'
        }
    },
    {
        eventName: "Echoes of Eco",
        img: "CSS/images/backgrounds/Echoes of Eco Sky.jpg",
        startMonth: 3, startWednesday: 3, endMonth: 4, endWednesday: 1,
        colors: {
            '--pure-pink': '#4ade80', // Vibrant Leaf Green
            '--pure-pink-hover': '#22c55e',
            '--pink-glass': 'rgba(15, 50, 25, 0.85)',
            '--pink-glass-hover': 'rgba(20, 70, 35, 0.95)',
            '--delicate-border': 'rgba(74, 222, 128, 0.6)',
            '--main-red': 'rgb(74, 222, 128)'
        }
    },
    {
        eventName: "Perplexplore",
        img: "CSS/images/backgrounds/Perplexplore Sky.jpg",
        startMonth: 4, startWednesday: 3, endMonth: 4, endWednesday: 5,
        colors: {
            '--pure-pink': '#d97706', // Oasis Amber
            '--pure-pink-hover': '#b45309',
            '--pink-glass': 'rgba(60, 30, 10, 0.85)',
            '--pink-glass-hover': 'rgba(80, 40, 15, 0.95)',
            '--delicate-border': 'rgba(217, 119, 6, 0.6)',
            '--main-red': 'rgb(217, 119, 6)'
        }
    },
    {
        eventName: "Life-Formula",
        img: "CSS/images/backgrounds/Ethereal Island Sky.jpg",
        startMonth: 5, startWednesday: 1, endMonth: 5, endWednesday: 4,
        colors: {
            '--pure-pink': '#2dd4bf', // Ethereal Cyan
            '--pure-pink-hover': '#14b8a6',
            '--pink-glass': 'rgba(15, 45, 50, 0.85)',
            '--pink-glass-hover': 'rgba(20, 60, 65, 0.95)',
            '--delicate-border': 'rgba(45, 212, 191, 0.6)',
            '--main-red': 'rgb(45, 212, 191)'
        }
    },
    {
        eventName: "SkyPainting",
        img: "CSS/images/backgrounds/SkyPainting Sky.jpg",
        startMonth: 5, startWednesday: 4, endMonth: 6, endWednesday: 2,
        colors: {
            '--pure-pink': '#d946ef', // Bright Fuchsia
            '--pure-pink-hover': '#c026d3',
            '--pink-glass': 'rgba(50, 15, 60, 0.85)',
            '--pink-glass-hover': 'rgba(70, 20, 80, 0.95)',
            '--delicate-border': 'rgba(217, 70, 239, 0.6)',
            '--main-red': 'rgb(217, 70, 239)'
        }
    },
    {
        eventName: "SummerSong",
        img: "CSS/images/backgrounds/SummerSong Sky.jpg",
        startMonth: 6, startWednesday: 2, endMonth: 7, endWednesday: 1,
        colors: {
            '--pure-pink': '#facc15', // Summer Yellow
            '--pure-pink-hover': '#eab308',
            '--pink-glass': 'rgba(60, 45, 10, 0.85)',
            '--pink-glass-hover': 'rgba(80, 60, 15, 0.95)',
            '--delicate-border': 'rgba(250, 204, 21, 0.6)',
            '--main-red': 'rgb(250, 204, 21)'
        }
    },
    {
        eventName: "MindBoggle", 
        img: "CSS/images/backgrounds/Psychic Island Sky.jpg",
        startMonth: 7, startWednesday: 1, endMonth: 7, endWednesday: 4,
        colors: {
            '--pure-pink': '#8b5cf6', // Psychic Purple
            '--pure-pink-hover': '#7c3aed',
            '--pink-glass': 'rgba(35, 15, 60, 0.85)',
            '--pink-glass-hover': 'rgba(50, 20, 80, 0.95)',
            '--delicate-border': 'rgba(139, 92, 246, 0.6)',
            '--main-red': 'rgb(139, 92, 246)'
        }
    },
    {
        eventName: "Anniversary Month",
        img: "CSS/images/backgrounds/Anniversary Month Sky.jpg",
        startMonth: 7, startWednesday: 4, endMonth: 9, endWednesday: 1,
        colors: {
            '--pure-pink': '#fbbf24', // Gold Island Gold
            '--pure-pink-hover': '#f59e0b',
            '--pink-glass': 'rgba(60, 50, 10, 0.85)',
            '--pink-glass-hover': 'rgba(80, 65, 15, 0.95)',
            '--delicate-border': 'rgba(251, 191, 36, 0.6)',
            '--main-red': 'rgb(251, 191, 36)'
        }
    },
    {
        eventName: "Spooktacle",
        img: "CSS/images/backgrounds/Spooktacle Sky.jpg",
        startMonth: 9, startWednesday: 2, endMonth: 10, endWednesday: 1,
        colors: {
            '--pure-pink': '#06b6d4', // Bone Island Cerulean/Aqua
            '--pure-pink-hover': '#0891b2',
            '--pink-glass': 'rgba(10, 45, 55, 0.85)',
            '--pink-glass-hover': 'rgba(15, 60, 70, 0.95)',
            '--delicate-border': 'rgba(6, 182, 212, 0.6)',
            '--main-red': 'rgb(6, 182, 212)'
        }
    },
    {
        eventName: "Beat Hereafter",
        img: "CSS/images/backgrounds/Beat Hereafter Sky.jpg",
        startMonth: 9, startWednesday: 4, endMonth: 10, endWednesday: 2,
        colors: {
            '--pure-pink': '#f97316', // Pumpkin Orange
            '--pure-pink-hover': '#ea580c',
            '--pink-glass': 'rgba(50, 25, 10, 0.85)',
            '--pink-glass-hover': 'rgba(70, 35, 15, 0.95)',
            '--delicate-border': 'rgba(249, 115, 22, 0.6)',
            '--main-red': 'rgb(249, 115, 22)'
        }
    },
    {
        eventName: "Feast-Ember",
        img: "CSS/images/backgrounds/Feast-Ember Sky.jpg",
        startMonth: 10, startWednesday: 3, endMonth: 10, endWednesday: 5,
        colors: {
            '--pure-pink': '#ef4444', // Autumn Red
            '--pure-pink-hover': '#dc2626',
            '--pink-glass': 'rgba(60, 15, 15, 0.85)',
            '--pink-glass-hover': 'rgba(80, 20, 20, 0.95)',
            '--delicate-border': 'rgba(239, 68, 68, 0.6)',
            '--main-red': 'rgb(239, 68, 68)'
        }
    },
    {
        eventName: "Festival of Yay",
        img: "CSS/images/backgrounds/Cold Island Sky.jpg",
        startMonth: 11, startWednesday: 1, endMonth: 0, endWednesday: 1,
        colors: {
            '--pure-pink': '#60a5fa', // Frosty Ice Blue
            '--pure-pink-hover': '#3b82f6',
            '--pink-glass': 'rgba(15, 35, 60, 0.85)',
            '--pink-glass-hover': 'rgba(20, 50, 80, 0.95)',
            '--delicate-border': 'rgba(96, 165, 250, 0.6)',
            '--main-red': 'rgb(96, 165, 250)'
        }
    }
];

// Fallback theme colors (Your original pink CSS variables)
const defaultThemeColors = {
    '--pure-pink': '#ff4d6d',
    '--pure-pink-hover': '#ff2a55',
    '--pink-glass': 'rgba(100, 15, 40, 0.85)',
    '--pink-glass-hover': 'rgba(130, 20, 50, 0.95)',
    '--delicate-border': 'rgba(255, 77, 109, 0.6)',
    '--main-red': 'rgb(255, 109, 109)'
};

const defaultBackground = {
    eventName: "No Event",
    img: "CSS/images/backgrounds/NoEventShellbeat.jpg",
    colors: defaultThemeColors
};

// 2. Function to inject CSS variables into the root
function applyThemeColors(colorsObj) {
    const root = document.documentElement;
    const themeToApply = colorsObj || defaultThemeColors;
    
    for (const [cssVar, colorValue] of Object.entries(themeToApply)) {
        root.style.setProperty(cssVar, colorValue);
    }
}

// 3. Central UI updater
// Central UI updater

function updateFavicon(eventName) {
    const faviconName = eventName === "None" || eventName === "No Event"
        ? "mammoticon.png"
        : `${eventName}.png`;

    const faviconPath = `./images/important/Favicons/${faviconName}`;

    let link = document.querySelector("link[rel='icon']");

    if (!link) {
        link = document.createElement("link");
        link.rel = "icon";
        document.head.appendChild(link);
    }

    link.type = "image/png";
    link.href = faviconPath;
}


function setEventUI(eventObj) {
    // console.log(`Setting UI for: ${eventObj.eventName}`);

    // 1. Set Favicon
    const faviconName =
        eventObj === defaultBackground || eventObj.eventName === "None"
            ? "mammoticon.png"
            : `${eventObj.eventName}.png`;

    const faviconPath = `./images/important/Favicons/${faviconName}`;

    let link = document.querySelector("link[rel~='icon']");

    if (!link) {
        link = document.createElement("link");
        link.rel = "icon";
        document.head.appendChild(link);
    }

    link.type = "image/png";
    link.href = faviconPath;

    // 2. Handle Default Background
    if (eventObj === defaultBackground) {
        return;
    }

    // 3. Set Background
    document.body.style.backgroundImage = `url('${eventObj.img}')`;
    document.getElementById('title').innerHTML =
        `MSM Combo Finder <br> ❖ ${eventObj.eventName} ❖`;

    // 4. Set Theme Colors
    applyThemeColors(eventObj.colors);
}

// 4. Testing Function for Developer Console
// Open your console and type: testEvent("Echoes of Eco")
function testEvent(eventName) {
    if (eventName.toLowerCase() === "none") {
        setEventUI(defaultBackground);
        return;
    }

    const foundEvent = background.find(e => e.eventName.toLowerCase() === eventName.toLowerCase());
    if (foundEvent) {
        setEventUI(foundEvent);
    } else {
        console.warn(`Event "${eventName}" not found! Check your spelling.`);
    }
}

// 5. Normal Initialization (Run on page load)
// This uses your date calculation function to find the right event
function initSeasonalUI() {
    const currentEvent = getCurrentBackground(); // (Your date-checking function)
    setEventUI(currentEvent);
}

// Start the script
initSeasonalUI();

// 2. Helper function to find the Nth Wednesday
function getNthWednesday(year, month, nth) {
    const date = new Date(year, month, 1);
    const day = date.getDay(); // 0 (Sun) to 6 (Sat)
    
    // Find the first Wednesday (3 represents Wednesday)
    const daysUntilWednesday = (3 - day + 7) % 7;
    date.setDate(1 + daysUntilWednesday);
    
    // Add weeks to reach the requested Nth Wednesday
    date.setDate(date.getDate() + (nth - 1) * 7);
    return date;
}

// 3. Main function to determine the current background
function getCurrentBackground() {
    const now = new Date();
    const currentYear = now.getFullYear();

    for (let i = 0; i < background.length; i++) {
        const event = background[i];
        
        let startDate = getNthWednesday(currentYear, event.startMonth, event.startWednesday);
        let endDate = getNthWednesday(currentYear, event.endMonth, event.endWednesday);
        
        // Handle events that cross over into the new year (like Festival of Yay: Dec -> Jan)
        if (event.endMonth < event.startMonth) {
            if (now.getMonth() <= event.endMonth) {
                // If it's currently January, the event started last year
                startDate = getNthWednesday(currentYear - 1, event.startMonth, event.startWednesday);
            } else {
                // If it's currently December, the event ends next year
                endDate = getNthWednesday(currentYear + 1, event.endMonth, event.endWednesday);
            }
        }
        
        // Check if today falls between the start and end dates
        if (now >= startDate && now < endDate) {
            return event;
        }
    }

    // If the loop finishes and no date matches, return the default
    return defaultBackground;
}

// 4. Apply it to your page
const currentEvent = getCurrentBackground();
// console.log(`Current Event: ${currentEvent.eventName}`);
document.body.style.backgroundImage = `url('${currentEvent.img}')`;

// --- DOUBLE CLICK EGGS TO LOAD MONSTER ---
statBox.addEventListener('dblclick', async (e) => {
    // Check if the click happened inside an egg chip
    const eggChip = e.target.closest('.inventory-egg-chip, .combo-parent-chip');
    if (!eggChip) return;

    // Extract the text label from the chip
    const labelEl = eggChip.querySelector('.inventory-egg-label-text, .combo-parent-name');
    if (!labelEl) return;

    const monsterName = labelEl.textContent.trim();
    const tn = findTrueName(monsterName);
    
    if (!isValidMonster(tn)) return;

    // Scroll to top so the user sees the UI change
    window.scrollTo({ top: 0, behavior: 'smooth' });

    // Standard UI update sequence
    const displayName = toDisplayCase(tn);
    searchInput.value = displayName;
    if (searchInputDof) searchInputDof.value = displayName;

    currentRarity = /^rare/i.test(tn) ? "Rare" : /^epic/i.test(tn) ? "Epic" : "Common";
    monsterImage.setAttribute('data-name', normalizeName(tn));
    
    tabsContainer.innerHTML = '';
    showMonsterUI(false);
    updateActiveTab();

    if (isDOF()) dofAgeMode = 'young';

    loadMonsterImage(tn);
    await costumeErrorHandling(tn);
    loadStats(tn);
});

(function loadMSMAPI() {
    const PRIMARY_API = `https://msm-api.pages.dev/msm.js`;
    const FALLBACK_API = `https://cdn.jsdelivr.net/gh/Gaboom63/MSM-API@${currentHash}/MSM/dist/msm.js`;
    const LOCAL_API = "../MSM-API/MSM/dist/msm.js"; 

    // console.log(LOCAL_API)

    function loadScript(src) {
        return new Promise((resolve, reject) => {
            const script = document.createElement("script");
            script.src = src;
            script.defer = true;
            script.onload = () => resolve(src);
            script.onerror = () => reject(src);
            document.head.appendChild(script);
        });
    }
    
    loadScript(LOCAL_API)
        .catch(() => {
            console.warn("Local API not found, trying Primary...");
            return loadScript(PRIMARY_API);
        })
        .catch(() => {
            console.warn("Primary failed, loading CDN fallback...");
            return loadScript(FALLBACK_API);
        })
        .then(src => { 
            console.log("✅ MSM API ready:", src);
            buildMonsterRegistry();
            updateRecentHistoryUI();
            loadNewsImages();
        })
        .catch(() => {
            console.error("🚨 All MSM API sources failed");
        });
})();

window.testSubsystemSpeeds = async function(monsterName) {
    const tn = findTrueName(monsterName);
    console.group(`🔍 [Subsystem Trace] Testing: "${tn}"`);
    
    const tStart = performance.now();

    // 1. Core Data Fetch
    const t1 = performance.now();
    const m = await getCachedMonsterData(tn, isDOF());
    console.log(`[1] getCachedMonsterData: ${(performance.now() - t1).toFixed(2)}ms`);

    // 2. Breeding Times & Elements
    const t2 = performance.now();
    const [times, combos, elements] = await Promise.all([
        m.getBreedingTime(),
        m.getBreedingCombos?.() || [],
        m.getElementImages()
    ]);
    console.log(`[2] Times/Combos/Elements (${combos.length} combos): ${(performance.now() - t2).toFixed(2)}ms`);

    // 3. Inventory Detection Check
    const t3 = performance.now();
    let invData = m.inventory || m['Wublin Inventory'] || m['Celestial Inventory'] || m['Wubbox Inventory'];
    if (!invData && !isDOF()) {
        try {
            const fallbackBase = currentHash === 'local-testing'
                ? '../../../MSM-API/MSM/data/Monsters'
                : `https://cdn.jsdelivr.net/gh/Gaboom63/MSM-API@${currentHash}/MSM/data/Monsters`;
            const res = await fetch(`${fallbackBase}/${encodeURIComponent(tn)}/data.json`);
            if (res.ok) {
                const rawJson = await res.json();
                invData = rawJson.inventory || rawJson['Wublin Inventory'] || rawJson['Celestial Inventory'];
            }
        } catch (e) {}
    }
    console.log(`[3] Inventory Data Resolution: ${(performance.now() - t3).toFixed(2)}ms (Has Inventory: ${!!invData})`);

    // 4. Combo HTML & Egg Mapping
    const t4 = performance.now();
    const rows = await Promise.all(combos.map(async c => {
        const ps = c.split(/\s\+\s|\sand\s/i).map(p => p.trim());
        if (ps.length >= 2) {
            const chips = await Promise.all(ps.map(async p => `
                <div class="combo-parent-chip">
                    ${isDOF() ? getDofEggHTML(p) : await getMsmEggHTML(p)}
                    <span class="combo-parent-name">${p}</span>
                </div>`));
            return `<div class="combo-row-item">${chips.join('<div class="combo-operator-plus"><i class="fas fa-plus"></i></div>')}</div>`;
        }
        return `<div class="combo-row-item-raw">• ${c}</div>`;
    }));
    console.log(`[4] Combo Chip Egg Generation: ${(performance.now() - t4).toFixed(2)}ms`);

    console.log(`%c✨ TOTAL PIPELINE TIME: ${(performance.now() - tStart).toFixed(2)}ms`, "color: lime; font-weight: bold;");
    console.groupEnd();
};