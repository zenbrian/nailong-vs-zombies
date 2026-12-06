// 所有可調數值集中在這裡。調手感只改這個檔。

export const CONFIG = {
  loop: {
    fixedDt: 1 / 60, // 遊戲邏輯固定 60Hz
    maxSubSteps: 5, // 單幀最多補幾個邏輯步
  },

  render: {
    maxPixelRatio: 1.5, // 桌機像素比上限
    mobileMaxPixelRatio: 1.0, // 手機像素比上限（少 55% 像素填充，搭像素霓虹風依然銳利）
    mobileMaxFps: 60, // 手機畫面更新上限（120Hz 螢幕也只畫 60 幀，省電、降溫）；0 = 不限制
    background: 0x2a1438, // 遠處霧色：配合 90s 霓虹 UI 改成暗紫色
    fogNear: 30,
    fogFar: 60,
  },

  camera: {
    fov: 40,
    pitchDeg: 55, // 俯角
    distance: 18, // 與追蹤點的距離（越小越近，但畫面看得到的範圍也越小）
    followSharpness: 8, // 越大跟得越緊
    runLeadDist: 2.5, // 奔跑時鏡頭往前看的距離
    leadSharpness: 3,
    // 受傷震動
    shakeMaxOffset: 0.45, // 最大晃動距離（世界單位）
    shakeMaxRoll: 0.035, // 最大歪斜角度（弧度，約 2 度）
    shakeDecay: 2.4, // 震動強度每秒衰減多少（1 / 2.4 ≈ 0.4 秒內平息）
    hurtTrauma: 0.55, // 一次受傷加多少震動（每點傷害按比例，10 傷害 = 0.55）
  },

  player: {
    size: 1,
    radius: 0.5,
    color: 0xffd23f,
    maxHp: 100,
    maxEnergy: 100,
    walkSpeed: 3.0, // 殭屍 3.3：走路會被追上
    runSpeed: 5.0, // 奔跑甩得掉
    turnSharpness: 14,
    invulnTime: 0.5,
    // 奶蛙模型（public/models/naiwa.glb，由 tools/rig-naiwa.mjs 產生）；載入失敗時退回黃色方塊
    modelUrl: 'models/naiwa.glb',
    modelHeight: 1.7, // 遊戲裡的身高（世界單位）
    outlineWidth: 0.025, // 描邊粗細（世界單位）
    outlineDepthPush: 0.12, // 描邊外殼往後推的距離：越大，凹摺處越不會冒出內部黑線（太大輪廓會斷）
    strideLength: 1.3, // 走路一個循環前進的距離：越大腳步越慢
    runStrideLength: 1.95, // 跑步一個循環前進的距離（比走路跨步大，避免奔跑時手腳狂甩）
    lowHpRatio: 0.3, // 血量低於這個比例，畫面邊緣持續泛紅
    armRestDown: 0.6, // 手臂往下放的角度（弧度）：模型原本兩手張開，放下來才自然；放太低會貼到肚子
  },

  energy: {
    runCostPerSec: 100 / 6, // 滿能量（100）剛好可跑 6 秒
    regenDelay: 0.8, // 停止奔跑後多久開始回復
    regenWalkPerSec: 15,
    regenIdlePerSec: 25,
    exhaustRecoverRatio: 0.15, // 力竭後能量回到最大值的 15% 才能再跑（最大能量升級後也跟著算）
  },

  joystick: {
    radiusPx: 60, // 外圈半徑（推到這裡 = 1.0）
    deadZone: 0.15,
    runEnter: 0.85, // 推到這裡以上就立刻奔跑（原本要維持 0.45 秒，手機上走路→奔跑會有延遲）
    runExit: 0.7, // 奔跑中退回這裡以下才恢復走路
    aimFireThreshold: 0.3, // 右搖桿推過這裡才開火（太小容易誤射）
  },

  // 主武器：奶泡彈。電腦版按住左鍵朝游標連射；手機版推右搖桿朝那個方向連射
  milkShot: {
    interval: 0.25, // 連射間隔（秒）
    speed: 20,
    life: 0.75, // 飛行多久後回收；射程 ≈ 20 × 0.75 = 15（原 1.2 ≈ 24，遠超出畫面）
    damage: 10,
    spawnOffset: 0.7, // 從奶蛙身前多遠射出（沒有槍時）
    height: 0.6, // 子彈高度（沒有槍時）；拿槍時改用槍口高度
    maxBulletHeight: 1.0, // 子彈最高高度：目前殭屍方塊高 0.9，太高看起來會從頭上飛過；換成殭屍模型後可依身高調高
  },

  projectile: {
    max: 300,
    radius: 0.28, // 命中判定半徑（原 0.18）
    spriteSize: 0.3, // 曳光彈圖片的高（世界單位；原 0.2）
    spriteStretch: 5, // 沿飛行方向拉長的倍率（光尾長度）
    spreadRad: 0.18, // 散射時每顆子彈之間的夾角（約 10 度）
    // 同一發射擊打中同一隻：武器原本的顆數（手槍 1、霰彈 5）全傷害，「散射」多出來的顆數只算這個比例
    // （預設值；角色武器可用 weaponStats.repeatHitMul 覆寫，霰彈槍 0.7）
    repeatHitMul: 0.4,
  },

  // 副武器：電漿球（原「環繞護盾」，只有攻擊、不擋東西，所以改成電漿球）
  orbitShield: {
    baseCount: 2, // 取得時的顆數，之後每級 +1
    radius: 2.0, // 繞行半徑
    angularSpeed: 3.2, // 弧度 / 秒
    size: 0.45, // 核心直徑
    height: 0.6, // 離地高度
    hitRadius: 0.45,
    damage: 8, // 之後每級 +20%
    hitCooldown: 0.5, // 同一隻殭屍多久才會再被電一次
    color: 0x7fd8ff, // 光暈顏色
    coreColor: 0xeafcff, // 核心（接近白的淡藍）
    glowScale: 2.4, // 光暈比核心大幾倍
    glowOpacity: 1.1, // 光暈中心亮度（往邊緣自然淡掉）
    flicker: 0.12, // 核心不規則跳動幅度
    flashTime: 0.15, // 命中後閃光秒數
    flashGlow: 0.6, // 命中時光暈放大比例
    trailCount: 5, // 拖尾節數（和光暈同一次 draw call）
    trailStep: 0.13, // 每節往後差幾弧度
    trailBrightness: 0.7, // 第一節拖尾的亮度（之後越來越淡）
  },

  // 副武器：震波
  shockwave: {
    cooldown: 3, // 秒；之後每級 -10%
    radius: 3.5, // 之後每級 +15%
    damage: 8, // 殭屍基礎血量 15：前期要兩下才殺得死，偏控場
    knockback: 1.2,
    color: 0xffe082,
  },

  // 副武器：連鎖閃電。每隔一段時間電奶蛙附近最近的殭屍，再跳到附近的下一隻
  chainLightning: {
    cooldown: 1.8, // 秒；之後每級 -10%
    jumps: 3, // 第一級總共電幾隻；之後每級 +1
    damage: 9, // 之後每級 +15%
    range: 7, // 第一下：離奶蛙多遠內的殭屍
    jumpRange: 3.5, // 每次跳躍的最遠距離
    knockback: 0.1,
    // 畫面：發光細線（1 次 draw call），每段切成幾節鋸齒
    color: 0x9fe8ff,
    life: 0.16, // 秒
    width: 0.45, // 光帶寬度（中間白熱的部分約 1/3）
    zigzag: 3, // 每段切成幾節
    jitter: 0.35, // 鋸齒偏移量
    height: 0.9,
  },

  // 副武器：奶漬。奔跑時在身後留下一攤牛奶，殭屍踩到會變慢（不扣血）
  milkPuddle: {
    dropInterval: 0.28, // 奔跑時每隔幾秒留一攤
    life: 2.5, // 秒
    lifePerLevel: 0.5,
    radius: 0.85,
    radiusPerLevel: 0.12, // 每級 +12%
    slow: 0.35, // 移動速度 -35%
    slowPerLevel: 0.07,
    maxSlow: 0.65, // 減速上限（冰奶也用這個上限）
    slowHold: 0.25, // 離開奶漬後還慢多久
    max: 24, // 同時最多幾攤（1 次 draw call）
    color: 0xffffff, // 顏色在貼圖裡（牛奶白、邊緣稍暗）
    opacity: 0.55, // 整體透明度（看得到底下的柏油路）
  },

  // 普卡的效果數值（冰奶、暴擊、帶刺奶皮、衝撞、背水一戰）
  cardMods: {
    ice: { slow: 0.25, slowPerLevel: 0.07, time: 1.2, tint: true }, // 奶泡命中讓殭屍變慢
    crit: { chance: 0.1, chancePerLevel: 0.07, mul: 2, mulPerLevel: 0.1 }, // 一定機率 ×2 傷害
    // 帶刺奶皮：殭屍碰到奶蛙就被彈開並受傷（傷害以主武器單發為準）
    thorns: { damageMul: 0.8, damageMulPerLevel: 0.35, knockback: 0.9, cooldown: 0.5 },
    // 衝撞：奔跑時撞到殭屍把牠撞飛並造成傷害，撞到的那一下不會被咬
    ram: { damageMul: 1.2, damageMulPerLevel: 0.4, knockback: 1.6, knockbackPerLevel: 0.2, cooldown: 0.6 },
    // 背水一戰：血越少，奶蛙的奶泡傷害越高（滿血 +0%，接近 0 血時 +maxBonus）
    lastStand: { maxBonus: 0.6, maxBonusPerLevel: 0.3 },
  },

  // 補給品：血量（愛心）與能量（閃電），卡通渲染（3 渲 2）
  pickup: {
    max: 48, // 愛心＋閃電的場上上限（多人 4 人探索空間較大，原 32；奶糖另外算，見 candy.max）
    pickupRange: 2.5, // 初始拾取範圍：進入這個距離就被吸過來（「大胃王」每級 +30%）
    healAmount: 25,
    energyAmount: 40,
    // 隨機生成：每個新載入的區塊各擲一次
    chunkHealChance: 0.5, // v0.18 由 0.36 提高（殺殭屍不再掉愛心，回血改靠跑圖）
    chunkEnergyChance: 0.42,
    chunkCooldown: 60, // 同一區塊多久內不會再生補給（秒）
    // 殭屍掉落（低機率，補給主要靠探索新區塊取得）：不掉愛心（v0.18 起），約 90 隻掉一顆閃電
    killHealChance: 0,
    killEnergyChance: 0.011,
    // 拾取：靠近時被吸過來（範圍受「大胃王」影響）
    collectDist: 0.9,
    magnetAccel: 30,
    magnetMaxSpeed: 14,
    despawnDist: 70,
    // 外觀
    size: 1.15, // 模型高度
    floatHeight: 1.1,
    spinSpeed: 2.6, // 旋轉速度（弧度 / 秒，約 2.4 秒轉一圈）
    spinTilt: 0.35, // 往後仰的角度（弧度），俯瞰時多看到一點正面
    outlineScale: 1.13, // 外框描邊的放大倍率
    healColor: 0xff4f8b,
    energyColor: 0xffd23f,
    outlineColor: 0x1a0526,
  },

  // 奶糖：撿到加經驗，同時是遊戲貨幣（每局結束時存進瀏覽器，之後給商店用）
  candy: {
    max: 64, // 場上上限（跟愛心／閃電分開算，不會擠掉補給）
    xp: 4, // 每顆給多少經驗（再乘「大胃王」加成）
    size: 1.0, // 模型寬度（含兩端糖紙）
    tilt: 0, // 額外旋轉（弧度）：像素圖本身已經是左下到右上斜放
    floatHeight: 0.8,
    ringScale: 0.75, // 地面光圈比補給小一點
    swaySpeed: 3, // 左右搖擺的速度（奶糖不整圈轉，一直面向鏡頭）
    swayAngle: 0.5, // 搖擺角度（弧度，約 ±30 度）
    scatter: 1.3, // 一次掉多顆時散開的半徑
    // 掉落：主要靠跑圖撿（鼓勵探索），殺殭屍是次要來源
    chunkChance: 0.72, // 每個新區塊有機率出現 1 顆（原 0.36，地圖奶糖加倍）
    killChance: 0.03, // 一般／快速殭屍：約 33 隻掉一顆
    tankMin: 3, // 坦克必掉 3～5 顆
    tankMax: 5,
    // 外觀：像素方塊堆成的奶糖（圖案見 toon.ts 的 CANDY_PIXELS）。
    // 奶白糖身，兩端糖紙一粉一青（不用黃色，避免跟閃電、奶蛙混在一起）
    // 每個像素字母的顏色（字母意思見 toon.ts 的 CANDY_PIXELS）；3D 模型與 HUD 圖示共用
    palette: {
      H: 0xffffff, // 糖身亮點
      L: 0xfff1d6, // 糖身亮面
      M: 0xffd9a8, // 糖身中間色
      S: 0xf0b27a, // 糖身暗面
      O: 0xc9805a, // 糖身外框
      p: 0xff9cf0, // 粉色糖紙：亮
      P: 0xff4fd8, //           中
      q: 0xb5179e, //           外框
      c: 0xa8fff6, // 青色糖紙：亮
      C: 0x3ff2e0, //           中
      d: 0x17a89b, //           外框
    } as Readonly<Record<string, number>>,
    ringColor: 0xff4fd8, // 地面光圈
  },

  progression: {
    maxAbilityLevel: 5,
    choices: 3,
    healCardAmount: 30, // 能力全滿後的替代卡片
    pickDelay: 0.35, // 卡片出現後多久才能點，避免搖桿手指誤觸
    // 升級所需經驗 = floor(base + perLevel × L + curve × L^power)，L = 目前等級
    // 門檻：3, 5, 7, 10, 13, 16 … Lv10 29、Lv15 50、Lv20 73、Lv30 130
    // 嫌後期太陡就調小 curve 或 power；嫌前期太快就調大 perLevel
    xpCurve: { base: 1.2, perLevel: 1.6, curve: 0.25, power: 1.7 },
  },

  /** 特殊升級：金卡（永久、每種一局只能拿一次）與紅卡（限時） */
  specialUpgrades: {
    // 每次升級出現金卡的機率，依等級分段（取符合的最高一段；未到第一段不會出現）
    goldChanceByLevel: [
      { level: 5, chance: 0.02 }, // 原 3%
      { level: 10, chance: 0.05 }, // 原 8%
      { level: 20, chance: 0.07 }, // 最高 7%（原 10%）
    ],
    goldOwnedMul: 0.5, // 每拿一張金卡，之後出現金卡的機率再 ×0.5（7% → 3.5% → 1.75%…）
    redChance: 0.4, // 沒出金卡時，出現紅卡的機率
    redMinLevel: 2,
    redDuration: 30, // 紅卡效果秒數
    redBlinkAt: 5, // 剩幾秒時 HUD 圖示開始閃
    // 吸血：每殺一隻回最大血量的比例；每秒最多回 maxPctPerSec（殺再快也不會無敵）
    lifesteal: { healPct: 0.01, tankHealPct: 0.06, behemothHealPct: 0.1, maxPctPerSec: 0.04 },
    sniper: { intervalMul: 1 / 0.6, damageMul: 2.5, tracerLen: 1.8 }, // 狙擊：攻速 -40%、傷害 ×2.5
    adrenaline: { damageTakenMul: 0.7 }, // 腎上腺素：奔跑不耗能量、受傷 -30%
    berserk: { damageMul: 1.3, intervalMul: 1 / 1.8 }, // 狂暴：傷害 +30%、攻速 +80%
    // 奶粉！：粉色奶蛙夥伴，主武器狀態跟奶蛙相同、傷害打折；不會受傷，殭屍不會追它
    buddy: {
      damageMul: 0.4, // 傷害是奶蛙的幾倍（v0.18 由 0.3 削弱成 0.25，2026-12 加強到 0.4）
      intervalMul: 1.2, // 開火間隔是奶蛙的幾倍：1.2 = 射速是奶蛙的 5/6（原 1.5）
      aimRange: 9, // 自動瞄準範圍
      retargetEvery: 0.2, // 每隔幾秒重新找最近的殭屍
      slotBack: 1.3, // 跟在奶蛙後方多遠
      slotSide: 1.1, // 偏到旁邊多遠
      arriveDist: 0.35, // 離跟隨點這麼近就停下
      runDist: 2.5, // 離跟隨點超過這個距離就用跑的
      speedMul: 1.1, // 走路、奔跑速度是奶蛙的幾倍（才追得上）
      teleportDist: 14, // 落後超過這個距離（例如卡在牆後）直接瞬移回來
      hueShiftDeg: 60, // 模型色相旋轉（YIQ 色彩空間）：黃 → 粉
      saturation: 1.15,
      brightness: 1.05,
      color: 0xff7ad9, // 出場閃光、HUD 等用的粉色
    },
    // 奶狗！：黃色小狗夥伴（近戰），衝去咬奶蛙附近的殭屍；不會受傷，殭屍不會追它
    // 自己的基礎數值（跟角色武器種類無關），再乘上奶蛙的升級倍率（奶泡增量、連發、狙擊、狂暴）
    // 開局：一口 24、每 0.5 秒咬一次（約 48 DPS，白金之蛙約 69）；一口只咬一隻，範圍比白金之蛙大
    dog: {
      damage: 24, // 一口的基礎傷害（原 15）
      interval: 0.5, // 基礎咬人間隔（秒），原 0.6
      minInterval: 0.25, // 再快也不會快過這個
      reach: 0.75, // 嘴巴碰得到的距離（從殭屍邊緣算）
      knockback: 0.4, // 把殭屍撞開的距離（原 0.8，推太遠要一直追）
      engageRange: 6, // 奶蛙這個範圍內的殭屍才會去咬
      leashDist: 9, // 離奶蛙超過這個距離就放棄目標回來
      retargetEvery: 0.25,
      slotBack: 1.0, // 平常跟在奶蛙後方多遠
      slotSide: 1.2, // 偏到旁邊多遠（跟粉色夥伴相反那側）
      arriveDist: 0.35,
      runDist: 2.5,
      walkSpeedMul: 0.55, // 走路速度 = 奶蛙奔跑速度 × 這個
      runSpeedMul: 1.2, // 奔跑速度 = 奶蛙奔跑速度 × 這個（比奶蛙快，衝得過去）
      turnSharpness: 14,
      teleportDist: 14,
      radius: 0.3,
      lungeDist: 0.35, // 撲咬往前衝多遠（只是畫面）
      modelUrl: 'models/yellow_dog.glb', // 還沒放就用方塊替代小狗
      modelHeight: 0.8,
      modelYaw: 0, // 模型朝向修正（弧度）：模型正面不是朝 +Z 時調這個
      outlineWidth: 0.02,
      color: 0xffd23f,
      // 骨頭動畫（角度單位：弧度）
      anim: {
        strideWalk: 0.7, // 走路時一個完整腳步循環前進的距離
        strideRun: 1.2,
        legSwingWalk: 0.45, // 大腿前後擺動角度
        legSwingRun: 0.8,
        kneeBend: 0.7, // 往前收腳時膝蓋彎的角度
        tailWag: 0.5, // 尾巴左右搖的角度
        tailWagSpeed: 9,
        tailUp: 0.35, // 尾巴翹起來的角度
        biteNeck: 0.35, // 咬人時脖子往下
        biteHead: 0.45, // 咬人時頭往下
      },
    },
    // 金卡「白金之蛙」：漂浮在奶蛙背後的替身，極近距離連打。範圍很小、單體傷害最高
    // 自己的基礎數值（跟角色武器種類無關），再乘上奶蛙的升級倍率（奶泡增量、連發、狙擊、狂暴）
    // 開局：一拳 6、每 0.12 秒一拳，每第 8 拳是 ×4 重拳（平均約 69 DPS，奶蛙約 40、小狗約 48）
    // 但只打得到面前一點點，而且只顧奶蛙身邊 4.5 以內的殭屍
    star: {
      damage: 6, // 一拳的基礎傷害
      punchInterval: 0.12, // 基礎出拳間隔（秒）
      minPunchInterval: 0.06, // 再快也不會快過這個
      finisherEvery: 8, // 每第幾拳是重拳
      finisherMul: 4, // 重拳傷害倍率
      knockback: 0.12, // 普通拳幾乎不推開（才打得到同一隻）
      finisherKnockback: 1.8, // 重拳把殭屍轟飛
      reach: 0.7, // 拳頭碰得到的距離（從殭屍邊緣算）：很短（原 0.5）
      arcDeg: 60, // 目標以外，順便打到的窄扇形
      engageRange: 4.5, // 奶蛙這個範圍內的殭屍才會出手（貼身保鑣；原 3）
      leashDist: 6, // 離奶蛙超過這個距離就放棄目標回來（要比 engageRange 大，原 4.5）
      retargetEvery: 0.2,
      slotBack: 1.25, // 平常浮在奶蛙正後方多遠（太近會跟奶蛙穿模）
      minGap: 0.75, // 跟奶蛙中心至少保持「奶蛙半徑 + 這個」的距離，轉身時繞過去不穿過身體
      followSharpness: 7, // 跟隨的平滑程度：越大跟越緊
      dashSpeedMul: 3.2, // 飄移速度 = 奶蛙奔跑速度 × 這個（開局 16）
      turnSharpness: 18,
      teleportDist: 12,
      radius: 0.35,
      modelUrl: 'models/star_platinum_naiwa.glb', // 沒有就用方塊替代
      modelHeight: 1.85, // 比奶蛙（1.7）高一點
      modelYaw: 0,
      outlineWidth: 0.025,
      color: 0x8a6cff, // 出場、瞬移、重拳的閃光顏色
      // 替身外觀特效
      look: {
        opacity: 0.72, // 身體透明度（1 = 不透明）
        emissive: 0x6a4cff, // 身體螢光顏色
        glow: 0.15, // 平常整個身體的螢光強度（太高會把臉洗白）
        glowPulse: 0.06, // 螢光呼吸的幅度
        glowRush: 0.15, // 連打時多亮
        rim: 1.4, // 輪廓光強度（越靠近身體邊緣越亮）
        rimPower: 2.2, // 輪廓光集中在邊緣的程度：越大越細
        auraColor: 0x9b7bff, // 輪廓光、外圍光暈顏色
        auraWidth: 0.035, // 光暈往外擴多寬（世界單位）：太寬會從頭髮、圍巾的凹摺穿出來
        auraOpacity: 0.22,
      },
      // 出拳特效
      punchFx: {
        ghostsPerPunch: 2, // 每一拳多冒幾個殘影拳頭
        ghostLife: 0.16, // 殘影存活秒數
        ghostSpeed: 7, // 殘影往前飛的速度
        ghostColor: 0xc9b6ff,
        burstLife: 0.14, // 命中衝擊光圈存活秒數
        burstSize: 0.9, // 命中光圈最後的大小
        finisherBurstSize: 2.4,
        finisherTrauma: 0.25, // 重拳鏡頭震動
      },
      // 骨頭動畫（角度單位：弧度）
      anim: {
        hover: 0.28, // 離地多高
        hoverBob: 0.06, // 上下飄的幅度
        hoverSpeed: 2.4,
        moveLean: 0.25, // 移動時身體前傾
        rushLean: 0.12, // 連打時身體前傾
        finisherLunge: 0.35, // 重拳往前衝多遠
        legHang: -0.2, // 漂浮時大腿微微往前
        legTrail: 0.55, // 移動時腿往後飄
        kneeBend: 0.55,
        toePoint: 0.35, // 腳尖朝下
        armDown: 0.68, // 平常手放下的角度（同奶蛙）
        rushTwist: 0.3, // 連打時肩膀扭轉
        // 呼吸（移動時最明顯）
        breathSpeed: 1.9, // 呼吸快慢（弧度/秒）：1.9 ≈ 3.3 秒一次
        breathIdle: 0.4, // 待機時的呼吸深度（移動時 = 1）
        breathBob: 0.05, // 吸氣時整隻浮高多少
        breathLean: 0.06, // 吸氣時身體往後仰
        breathChest: 0.08, // 吸氣時挺胸的角度
        breathSwell: 0.035, // 吸氣時胸口撐大的比例
        armTrail: 0.3, // 移動時手往後拖的角度
        armLift: 0.1, // 吸氣時手微微抬起
        flutter: 0.14, // 移動時兩腳輪流往後撥的角度
        flutterSpeed: 3.4,
        punch: {
          guardUpperY: -0.7, // 連打準備：大臂往前
          guardUpperZ: -0.35,
          guardLowerY: -1.4, // 前臂折到胸前
          upperY: -1.35, // 打出去：整隻手伸到正前方
          upperZ: -0.12,
          lowerY: -0.05,
        },
      },
    },
  },

  enemy: {
    max: 800, // 場上數量上限
    size: 0.9,
    radius: 0.45,
    color: 0x4caf50,
    hp: 15, // 基礎血量（乘上難度表的血量倍率）；原本 10，整體 ×1.5，開局奶泡彈要兩發
    speed: 3.3, // 比奶蛙走路 3.0 快，比奔跑 5.0 慢
    contactDamage: 10,
    xp: 1,
    // 閒晃
    wanderSpeedMul: 0.25,
    wanderChangeMin: 2,
    wanderChangeMax: 4,
    wanderIdleChance: 0.3, // 換方向時有機率乾脆站著
    // 追擊
    detectRadius: 9, // 玩家進入這個距離就開始追（約在 16:9 畫面前方 10.7／左右 11.6 之內，避免畫面外的殭屍先醒）
    alertRadius: 3, // 開始追時，附近閒晃的同伴也跟著追（只傳一層，實際影響範圍 ≈ detect + alert = 12）
    giveUpRadius: 30, // 玩家跑出這個距離……
    giveUpTime: 3, // ……超過這麼久就放棄，回到閒晃
    // 群體
    separation: 0.6, // 互推強度（0~1；1 = 每步把重疊完全推開）。實測 0.6 最穩、不抖
    maxSeparationStep: 0.08, // 每步互推位移上限，避免擠成一團時抖動
    maxNeighbors: 12, // 每隻最多看幾個鄰居
    // 遠處省運算（所有平台）：離奶蛙超過這個距離的殭屍，每 farSimInterval 步才算一次互推與建築碰撞，其他步照常移動
    farSimDist: 24, // 要大於畫面最遠角落（約 19～20.5），玩家看不到差別
    farSimInterval: 3, // 1 = 不省
    // 追擊尋路（流場）：以奶蛙為中心的方格，殭屍沿著路繞過建築，不再卡在牆後
    flowField: {
      enabled: true,
      cells: 128, // 每邊格數；範圍 = cells × cellSize（128 = 奶蛙前後左右各 64），超出範圍的殭屍直線追
      cellSize: 1, // 格子邊長（世界單位）
      padding: 0.4, // 建築往外擴多少才算擋住（殭屍半徑 0.45，格子中心離牆 0.5 剛好擠得過）
      recenterSnap: 16, // 奶蛙每移動這麼遠，格子才重新對齊並重畫障礙
      interval: 0.15, // 奶蛙換格時，最快每幾秒重算一次路徑距離
    },
    // 受擊
    knockback: 0.25,
    flashTime: 0.1,
    // 清除
    despawnDist: 70, // 超過這個距離直接移除
    cullMinDist: 28, // 滿額時，只會清掉這個距離外、畫面外的殭屍
    // 殭屍模型（public/models/zombie_1~3.glb，由 tools/rig-zombie.mjs 產生）；載入失敗時退回綠色方塊
    modelUrls: ['models/zombie_1.glb', 'models/zombie_2.glb', 'models/zombie_3.glb'] as readonly string[],
    modelHeight: 1.78, // 遊戲裡的身高（世界單位；奶蛙 1.7）
    outlineWidth: 0.024, // 描邊粗細（世界單位）
    outlineDepthPush: 0.11, // 描邊外殼往後推的距離
    strideLength: 1.45, // 走一個步態循環前進的距離
    mobileOutline: true, // 手機（觸控螢幕）也畫殭屍描邊；手機卡頓時改成 false，可省下近處殭屍一半的頂點運算
    outlineDist: 16, // 離奶蛙這個距離內畫描邊；目前與 lodFarDist 相同 = 近處模型一律有描邊（調小可省效能：後排改成不描邊）。原 11，16:9 畫面兩側看得到約 15.6，改 16 讓畫面內一律有描邊
    animFrameLerp: false, // 動畫格與格之間內插：開了更滑順，但殭屍的頂點運算加倍
    lodFarDist: 16, // 離奶蛙超過這個距離，改用低面數、無描邊的遠處模型。原 11 時畫面兩側看得到遠處模型（貼圖模糊、沒描邊），改 16 = 只在畫面外使用
    // 殭屍種類（索引 = 種類編號：0 一般、1 快速、2 坦克、3 巨石巨屍、4 Boss）；數值都是乘在上面的基礎值上
    kinds: [
      { name: '一般', speedMul: 1, hpMul: 1, damageMul: 1, scale: 1, knockbackMul: 1, xp: 1 },
      // 快速型：比奶蛙走路快很多、但奔跑甩得掉（簡單 4.3、困難 4.5，奶蛙奔跑 5.0）；血少；身上偏紅。原 1.4 太快
      { name: '快速', speedMul: 1.3, hpMul: 0.5, damageMul: 0.8, scale: 0.92, knockbackMul: 1.2, xp: 1 },
      // 坦克：體型大、很耐打、撞到很痛、幾乎擊不退；身上偏暗
      { name: '坦克', speedMul: 0.72, hpMul: 10, damageMul: 2, scale: 1.4, knockbackMul: 0.15, xp: 10 },
      // 巨石巨屍：2:00 起屍潮登場，血量比巨人更高、能高拋巨石越障並留下持續地形傷害區（反死路龜點）
      { name: '巨石巨屍', speedMul: 0.56, hpMul: 22, damageMul: 2.8, scale: 1.85, knockbackMul: 0.04, xp: 25 },
      // 4～7：Boss（由 BossDirector／BossSystem 生成；血量再乘上 boss.slotHpMul）。經驗改成「保底升一級」（見 Game）
      // 推土巨屍：慢、硬、撞人很痛；衝撞撞牆會暈
      { name: '推土巨屍', speedMul: 0.72, hpMul: 91, damageMul: 2.4, scale: 2.7, knockbackMul: 0, xp: 0 },
      // 屍母：保持距離、產卵、吐酸液
      { name: '屍母', speedMul: 0.62, hpMul: 74, damageMul: 1.8, scale: 2.4, knockbackMul: 0, xp: 0 },
      // 雙生屍・大哥「鐵棺」：又大又慢、很硬（鐵棺＋瘋狗合計比推土巨屍少一點）
      { name: '鐵棺', speedMul: 0.58, hpMul: 45, damageMul: 2.4, scale: 2.9, knockbackMul: 0, xp: 0 },
      // 雙生屍・小弟「瘋狗」：小、快、血少（單隻 Boss 血量的 45%）
      { name: '瘋狗', speedMul: 1.2, hpMul: 32, damageMul: 1.55, scale: 1.75, knockbackMul: 0.05, xp: 0 },
      // 8：屍母的蛋（不會動、不會咬人；沒打破就孵出一群快速殭屍）
      { name: '屍蛋', speedMul: 0, hpMul: 5, damageMul: 0, scale: 1.1, knockbackMul: 0, xp: 1 },
    ] as readonly {
      name: string;
      speedMul: number;
      hpMul: number;
      damageMul: number;
      scale: number;
      knockbackMul: number;
      xp: number;
    }[],
  },

  /** 巨石巨屍（反死路龜點頭目）：2:00 起隨屍潮登場，高拋巨石＋持續地形範圍傷害 */
  behemoth: {
    modelUrl: 'models/zombie_behemoth.glb',
    spawnMinTime: 120, // 2:00 之後的屍潮才帶（屍潮改為 1:00、3:00、5:00…，所以實際從 3:00 那波開始）
    maxAlive: 6, // 屍潮刷新時的場上存活上限（原 3）
    hardMax: 6, // 硬性上限：任何來源（含除錯 H）場上最多幾隻；也是模型批次與頭頂血條的容量
    // 每波屍潮帶幾隻：2:00 起 1 隻，之後每 2 分鐘 +1，最多 maxPerWave（實際還要扣掉場上還活著的）
    maxPerWave: 6,
    perWaveStepSec: 120,
    outlineWidth: 0.022,
    outlineDepthPush: 0.1,
    // 拋石 AI：偏好保持距離丟石頭，不主動貼身近戰
    throwMinDist: 2.5, // 原 4.5：近一點也會丟（貼身時才純靠碰撞傷害）
    throwMaxDist: 17, // 拋投最大距離（涵蓋死路與轉角）
    throwCooldown: 4.5, // 兩次拋石間隔（秒），原 6.0
    firstThrowDelay: 1.0, // 進場後多快開始第一次拋石，原 1.8
    preferDist: 9, // 冷卻中且比這個距離近時，不再往前逼近，改成停步／後退保持距離
    retreatDist: 6, // 比這個距離近時往後退
    retreatSpeedMul: 0.6, // 後退速度（相對於前進速度）
    windupTime: 1.1, // 蓄力舉石時間（同時顯示地面預警紅圈）
    flightTime: 0.95, // 巨石空中飛行時間（依距離微調）
    recoverTime: 0.5, // 拋出後收勢硬直
    leadFactor: 0.35, // 對移動中玩家的輕微預判係數（原地龜點則正中腳下）
    arcHeight: 7.5, // 高拋頂點高度（高於 5.1m 最高建築，可越牆砸入死路）
    boulderRadius: 0.62, // 巨石外觀半徑
    // 砸地爆發
    impactRadius: 2.6,
    impactDamage: 22,
    impactTrauma: 0.45,
    // 殘留裂地持續傷害區
    hazardRadius: 2.5,
    hazardDuration: 6.5,
    hazardTickInterval: 0.55,
    hazardTickDamage: 8,
    hazardSlowMul: 0.8, // 區內移動緩速 20%
    maxHazards: 8, // 最多同時保留幾塊地形傷害區
    // 擊殺獎勵
    candyDrops: 3,
  },

  /**
   * 發電機（目前只有單人）：像補品一樣，新區塊有機率出現一台壞掉的發電機。
   * 走進圓圈開始修理 → 有人站在圈內時進度往前走（離開就暫停），同時周圍持續湧出殭屍 → 守滿 holdTime 秒就修好 → 直接升一級（平常的三選一）。
   */
  generator: {
    enabled: true,
    chunkChance: 0.15, // 每個新載入的區塊有機率出現一台（原 0.05 太少見）
    firstAt: 30, // 開局幾秒後才會開始出現
    maxBroken: 2, // 場上同時最多幾台還沒修好的
    minGap: 60, // 兩台之間至少隔幾秒才會再生成
    minPlayerDist: 14, // 生成點離玩家至少多遠
    minApart: 24, // 兩台發電機之間至少多遠
    lifetime: 120, // 還沒修的發電機生成後幾秒沒人來修就消失（開始修之後不會消失；原本是離太遠就消失）
    expireWarn: 15, // 剩幾秒時頭上的 ⚡ 開始閃
    despawnDist: 70, // 修好的發電機離玩家超過這個距離就移除
    ringRadius: 4, // 走進這個範圍就開始修
    bodyRadius: 1.3, // 本體碰撞半徑（玩家走不進去）
    holdTime: 20, // 要在圈內守幾秒（離開圈子進度暫停、不會倒退）
    waveMul: 0.8, // 守的這段時間總共湧出的殭屍是一般屍潮的幾倍（分批，只有有人在圈內時才會湧出）
    batchEvery: 2.5, // 每隔幾秒湧出一小批
  },

  /** Boss 與通關（規劃見 docs/PLAN-bosses.md）。目前只在單人模式啟用，Boss 先用放大的一般殭屍代替 */
  boss: {
    enabled: true,
    count: 3, // 打倒幾隻算通關
    // Boss 專屬模型（Hunyuan3D 產生、tools/rig-zombie.mjs 綁骨架）：推土巨屍、屍母、鐵棺、瘋狗
    models: {
      urls: ['models/boss_dozer.glb', 'models/boss_mother.glb', 'models/boss_iron.glb', 'models/boss_dog.glb'] as readonly string[],
      maxPerKind: 4, // 每種同時最多畫幾隻（超過的退回放大的普通殭屍）
      outlineWidth: 0.03, // 畫面上的描邊粗細（世界單位）
      leapHeight: 2.2, // 跳躍時離地最高多高（世界單位）
    },
    interval: 210, // Boss 時鐘：每隔幾秒出一隻（只有場上沒有 Boss 時才計時）
    warnTime: 60, // 出場前幾秒廣播並開始縮圈
    countdownFrom: 10, // 最後幾秒中央大字倒數
    // 縮圈期間：四面八方陸續來殭屍（只有一般／跑者，沒有坦克和投石巨屍），量比屍潮少
    shrinkEvery: 8, // 每隔幾秒來一批（縮圈一開始就先來一批）
    shrinkMul: 0.25, // 每批是一般屍潮的幾倍（整個縮圈期間大約 2 波屍潮的量）
    // 三隻 Boss 每局都會出現，出場順序隨機
    // 依出場順序（第 1／2／3 隻）的倍率；血量另外會乘上當下難度的 hpMul（已隨時間成長），所以這裡不用拉太開
    slotHpMul: [0.75, 1.3, 2] as readonly number[], // 第 1 隻比較弱、之後拉大（原 1 / 1.25 / 1.6）
    slotDamageMul: [0.8, 1.15, 1.5] as readonly number[], // 原 1 / 1.15 / 1.3
    // 招式冷卻在預警／出招／收招期間也會倒數；收招回到走路後每招至少再等 moveGap 秒
    moveGap: 0.8,
    slotCdMul: [1.15, 0.9, 0.75] as readonly number[], // 招式冷卻（越大越慢出招；原 1 / 0.9 / 0.8）
    // 2026-12 Boss 調整：血量 −30%（鐵棺 −40%）、招式冷卻 ×0.85、傷害 +20%，拿掉狂暴（太強）
    // 狂暴（第 3 隻推土巨屍、屍母血量低於一半）：目前關閉；雙生屍沒有狂暴，悲憤照舊
    enrage: false,
    enrageAt: 0.5,
    enrageSpeedMul: 1.3,
    enrageDamageMul: 1.2,
    enrageCdMul: 0.7,
    /** 推土巨屍：衝撞（撞牆／建築暈眩、暈眩時受傷加重）＋踏地震波 */
    dozer: {
      name: '推土巨屍',
      chargeFirst: 3, // 登場後幾秒第一次衝撞
      chargeCd: 5, // 原 7 → 6 → 5
      chargeWindup: 0.65, // 地上紅色長條預警（原 1.0；方向一開始就鎖定，橫向閃還來得及）
      chargeWindup2: 0.6, // 狂暴時第二次衝撞的預警
      chargeMinDist: 4,
      chargeSpeed: 17,
      chargeLen: 34, // 最多衝多遠（比整個場地還長：沒撞到人就會撞上空氣牆）
      chargeWidth: 2.8,
      chargeDamage: 24, // 原 20
      wallStun: 2, // 撞牆暈眩秒數
      stunTakenMul: 1.5, // 暈眩時受到的傷害倍率
      recover: 0.6,
      stompCd: 5.5, // 原 8 → 6.8 → 5.5
      stompRange: 8, // 玩家在這個距離內才會踏地
      // 踏地：朝玩家方向的扇形（原本是往外擴散的整圈震波，跑不掉也閃不掉），預警時往旁邊閃出扇形就躲得掉
      stompWindup: 1.0, // 原 0.8
      stompRadius: 9, // 扇形半徑
      stompHalfAngle: 0.7, // 扇形半角（弧度，約 80° 寬）
      stompDamage: 17, // 原 14
    },
    /** 屍母：保持距離、產卵（沒打破就孵化）、吐酸液（落地留下持續傷害區） */
    mother: {
      name: '屍母',
      preferDist: 10,
      retreatDist: 7,
      eggFirst: 4,
      eggCd: 10, // 原 13 → 11 → 10
      eggMin: 3,
      eggMax: 5,
      eggSpread: 3.4, // 蛋放在身邊多遠
      eggHatch: 5, // 幾秒內沒打破就孵化
      eggRunners: 3, // 一顆蛋孵出幾隻快速殭屍
      layTime: 0.8, // 產卵時停下來的時間
      acidFirst: 2,
      acidCd: 3.1, // 原 3.6
      acidRange: 24,
      acidWindup: 0.4,
      acidFlight: 1.0, // 酸液飛行時間（地上紅圈預警）
      acidRadius: 2.4,
      acidImpact: 10, // 直接被砸到的傷害（原 8）
      acidPool: 6, // 酸液池持續秒數
      acidDps: 9.6, // 原 8
      acidTick: 0.5,
    },
    /** 雙生屍：兩隻一起登場，都打倒才算贏；兩隻之間有光束、先倒一隻另一隻會悲憤 */
    twins: {
      name: '雙生屍',
      spawnGap: 4, // 兩隻並排出現的間距
      smashCd: 3.8, // 原 4.5
      smashRange: 6,
      smashHalfAngle: 0.75, // 扇形半角（弧度）
      smashWindup: 1.2,
      smashDamage: 24, // 原 20
      guardFrac: 0.35, // 鐵棺站在「瘋狗 → 玩家」連線上的位置（擋子彈）
      leapFirst: 3,
      leapCd: 4.5, // 原 6 → 5.1 → 4.5
      leapMinDist: 4,
      leapRange: 15,
      leapWindup: 1.0,
      leapTime: 0.45,
      leapRadius: 2.4,
      leapDamage: 19, // 原 16
      orbitRadius: 5.5,
      dashCd: 3.8, // 原 4.5
      dashSpeed: 14,
      dashTime: 0.45,
      beamWidth: 0.35,
      beamDamage: 5, // 原 4
      beamTick: 0.5,
      recover: 0.5,
      // 悲憤：先倒一隻，另一隻回血、變快，並學會對方的招式（排第 3 隻時加倍）
      griefHeal: 0.1, // 原 0.15
      griefSpeedMul: 1.2,
      griefHeal3: 0.18, // 原 0.25
      griefSpeedMul3: 1.35,
    },
    stunMul: 0.2, // 定身時間倍率（避免被控到死）
    waveAt: 75, // 每個 Boss 週期第幾秒來屍潮（之後每 interval 秒一波，離 Boss 登場 135 秒、離廣播 75 秒）
    // Boss 戰期間完全不刷殭屍（屍潮、地圖刷怪都停；見 Spawner.spawnPaused）
    // 獎勵
    rewardCandies: 5, // 每打倒一隻掉幾顆奶糖
    clearCandies: 30, // 通關額外奶糖（再乘難度倍率）
    unlockByClear: true, // 通關簡單解鎖普通、通關普通解鎖困難（已經玩過的難度一律視為已解鎖）
    // 毒圈：廣播時圈住所有玩家，分兩段縮到最終圈（最終圈偏離起始圓心，要跑一段路），Boss 登場後變成「只進不出」的空氣牆
    arena: {
      startPad: 8, // 起始圓 = 包住所有玩家的最小圓 + 這麼多
      startMin: 70, // 原 30（單人一律是這個）
      startMax: 90, // 原 60
      midRadius: 40, // 第一段縮到這麼大
      finalRadius: [16, 18, 20, 22] as readonly number[], // 依人數（索引 = 人數 - 1）
      finalOffset: [30, 45] as readonly number[], // 最終圓心離起始圓心多遠（隨機方向，挑建築最少的位置）
      // 縮圈時間表（廣播後第幾秒）：0～8 不動、8～25 縮到中圈、25～35 停、35～52 縮到最終圈、52～60 停
      shrink1: [8, 25] as readonly number[],
      shrink2: [35, 52] as readonly number[],
      outsideDps: 10, // 圈外每秒扣血
      outsideTick: 0.5, // 圈外扣血間隔（秒）
      bossSpawnFrac: 0.55, // Boss 出現在最終圓內、離圓心「半徑 × 這個比例」的位置（在玩家對面）
    },
  },

  spawner: {
    chunkCooldown: 45, // 同一區塊多久內不重刷（秒）
    chunkMemory: 200, // 最多記住幾個區塊的刷怪時間
    minPlayerDist: 22, // 刷怪點與奶蛙的最小距離；只看距離不看鏡頭。16:9 畫面最遠角落約 19（奔跑往前看時約 20.5），22 確保在畫面外
    offscreenMarginNdc: 0.2, // 滿額清除時判斷「畫面外」多留的邊（螢幕座標比例）
    pointRetries: 6,
    groupRadius: 3.5, // 同一群殭屍散開的半徑
    openingFactor: 1, // 開局周圍區塊的刷怪數量倍率（原 0.5；開局殭屍太少找不到，改成跟一般區塊一樣）
    chunkMin: 4, // 每個新區塊至少刷幾隻（原 2；地圖殭屍算經驗包，多一點升級比較順）
    // 屍潮
    firstWaveAt: 60, // 第一波 1:00 來
    waveInterval: 120, // 之後每 2 分鐘一次（3:00、5:00、7:00…），原本每 60 秒太頻繁
    waveWarning: 3, // 來襲前幾秒開始警告
    waveRadius: 22, // 包圍圈半徑（該點在建築裡或太靠近隊友會再往外推）；跟 minPlayerDist 一樣確保在畫面外
    waveBatches: 4, // 每波屍潮分幾批陸續湧出（避免 1 幀內 360° 瞬間貼臉與卡頓）
    waveBatchInterval: 2, // 各批之間的間隔秒數（4 批共 6 秒刷完）
  },

  // 難度時間表（兩點之間線性插值；最後一點之後依 perMinute 繼續成長）
  difficulty: {
    // 前 45 秒熱身；1:00 起殭屍要兩槍才死、數量明顯變多；之後血量成長跟得上能力升級
    // 血量加速成長（跟得上玩家傷害 × 攻速 × 多發的相乘成長）：1:00 13、3:00 32、5:00 60、7:00 110
    // runner = 快速型殭屍佔比（1:00 起出現）；tanks = 每波屍潮帶幾隻坦克
    // chunkMax = 進入新區塊時每塊最多刷幾隻（最少 spawner.chunkMin）：地圖殭屍算經驗包，整體 +4（開局 12，5:00 為 18，之後每分鐘 +1.6）
    table: [
      { t: 0, chunkMax: 12, wave: 15, hpMul: 1.0, runner: 0, tanks: 0 },
      { t: 45, chunkMax: 13, wave: 22, hpMul: 1.05, runner: 0, tanks: 1 },
      { t: 90, chunkMax: 14, wave: 32, hpMul: 1.8, runner: 0.15, tanks: 1 },
      { t: 180, chunkMax: 15, wave: 45, hpMul: 3.2, runner: 0.2, tanks: 2 },
      { t: 300, chunkMax: 18, wave: 60, hpMul: 6.0, runner: 0.25, tanks: 3 },
    ],
    perMinute: { chunkMax: 1.6, wave: 8, hpMul: 2.5, runner: 0.02, tanks: 0.5 },
    runnerMax: 0.35, // 快速型佔比上限
    tanksMax: 8, // 每波坦克上限
    // 殭屍數量（區塊刷怪上限、屍潮大小、每波坦克數）：三個難度統一照「普通」的曲線，難度只差在殭屍數值
    count: {
      timeScale: 0.82, // 數量曲線的時間流速（= 普通的 timeScale）
      timeOffset: 0,
      mul: 1.15, // 數量倍率（= 普通原本的 countMul）
    },
    // 難度模式：集中管理所有難度倍率（日後調整只改這裡）
    // hardUnlockRequired = false 代表困難預設解鎖；改為 true 時需先在「普通」存活滿 hardUnlockNormalSec 秒
    hardUnlockRequired: false,
    hardUnlockNormalSec: 180,
    modes: {
      // 2026-12：數量三個難度統一（見 count），簡單殭屍變多 → 傷害與速度再降一點；困難殭屍變少 → 用速度、傷害、跑者補
      easy: {
        label: '簡單',
        color: '#52e59f',
        candyMul: 1, // 結算奶糖倍率（無條件捨去）
        timeScale: 0.68, // 殭屍血量／跑者比例的成長速度（越小成長越慢）
        timeOffset: 0, // 難度時間偏移（秒）
        hpMul: 0.65, // 殭屍血量倍率
        runnerAdd: 0, // 跑者出現後，佔比再加多少
        speedMul: 0.88, // 殭屍移動速度倍率（原 0.9）
        damageMul: 0.5, // 殭屍傷害倍率（碰撞＋巨石；原 0.6）
        bossDamageMul: 0.6, // Boss 傷害倍率（招式、酸液、光束、碰撞）
        behemothThrowCd: 8, // 巨石巨屍拋石冷卻（秒；原 7.5）
      },
      normal: {
        label: '普通',
        color: '#ffa93a',
        candyMul: 1.25,
        timeScale: 0.82,
        timeOffset: 0,
        hpMul: 0.8,
        runnerAdd: 0,
        speedMul: 0.94,
        damageMul: 0.8,
        bossDamageMul: 0.8,
        behemothThrowCd: 6.0,
      },
      hard: {
        label: '困難',
        color: '#ff4f6a',
        candyMul: 1.5,
        timeScale: 1.25,
        timeOffset: 0,
        hpMul: 1.1,
        runnerAdd: 0.1, // 跑者佔比 +10%
        speedMul: 1.08, // 原 1.02
        damageMul: 1.4, // 原 1.2
        bossDamageMul: 1.2, // Boss 傷害維持原本的 1.2
        behemothThrowCd: 4.0, // 原 4.5
      },
      // 地獄：通關困難才解鎖（沒解鎖前主畫面、多人房間都看不到）。數量、速度、跑者同困難，只加血量與傷害
      hell: {
        label: '地獄',
        color: '#c04bff',
        candyMul: 2,
        timeScale: 1.25,
        timeOffset: 0,
        hpMul: 1.7, // 困難的 1.55 倍（Boss 血量也吃這個）
        runnerAdd: 0.1,
        speedMul: 1.08,
        damageMul: 2.4, // 一般殭屍碰一下 24 血（困難 14）
        bossDamageMul: 1.8, // 困難的 1.5 倍
        behemothThrowCd: 4.0,
      },
    },
  },

  spatialHash: {
    cellSize: 2,
    gridBits: 7, // 128×128 的循環格子
  },

  world: {
    chunkSize: 32, // 區塊邊長
    gridCell: 4, // 區塊內小格線間距（只是視覺參考）
    templateCount: 20, // 場景模板數
    loadRadius: 1, // 1 = 玩家周圍 3×3
    unloadRadius: 2, // 相距超過 2 格才回收（緩衝，防止邊界抖動）
    poolSize: 100, // 同時存在的區塊上限：單人 (2*unloadRadius+1)^2 = 25；多人 4 人分散時最多 4×25
  },

  // 路邊廢棄車輛（一般小型車 5 色、貨車 3 色；模型由 tools/build-vehicles.mjs、貼圖由 tools/pack-vehicle-textures.mjs 產生）
  vehicles: {
    sedan: {
      modelUrl: 'models/vehicle_sedan.glb',
      textureUrls: [
        'textures/vehicles/sedan_1_red.jpg',
        'textures/vehicles/sedan_2_yellow.jpg',
        'textures/vehicles/sedan_3_blue.jpg',
        'textures/vehicles/sedan_4_white.jpg',
        'textures/vehicles/sedan_5_green.jpg',
      ] as readonly string[],
      length: 4.1,
      width: 2.0,
      height: 1.5,
    },
    truck: {
      modelUrl: 'models/vehicle_truck.glb',
      textureUrls: [
        'textures/vehicles/truck_1_white.jpg',
        'textures/vehicles/truck_2_orange.jpg',
        'textures/vehicles/truck_3_olive.jpg',
      ] as readonly string[],
      length: 5.5,
      width: 2.24,
      height: 2.48,
    },
    outlineWidth: 0.03,
    outlineDepthPush: 0.09,
  },

  // 路邊 3D 建築群（暗夜冷紫背景濾鏡 + 5 個合併 InstancedMesh；一般建築用 256px 貼圖＋實例染色，超商僅招牌與落地窗微發光）
  buildings: {
    baseFootprint: 7.5, // 模型基準佔地 7.5 × 7.5
    // 一般建築每棟實例的暗夜背景濾鏡色票（壓暗約 35% 並帶微暗紫冷調，融入遠霧 #2a1438）
    bgTintPalette: [0x9c95b2, 0xb09aa6, 0x92a4b0, 0xa69fae, 0x968fae] as readonly number[],
    // 便利商店本體牆面／屋頂一樣套暗夜濾鏡；招牌與落地窗則靠 emissiveMap 單獨發光
    storeBaseTint: 0xa69eb8,
    storeEmissiveIntensity: 0.48,
    low: {
      modelUrl: 'models/bldg_low.glb',
      textureUrl: 'textures/buildings/bldg_low.jpg',
      height: 3.0,
    },
    mid: {
      modelUrl: 'models/bldg_mid.glb',
      textureUrl: 'textures/buildings/bldg_mid.jpg',
      height: 4.2,
    },
    tall: {
      modelUrl: 'models/bldg_tall.glb',
      textureUrl: 'textures/buildings/bldg_tall.jpg',
      height: 5.1,
    },
    storeWarm: {
      modelUrl: 'models/bldg_store_warm.glb',
      textureUrl: 'textures/buildings/bldg_store_warm.jpg',
      emissiveUrl: 'textures/buildings/bldg_store_warm_emissive.jpg',
      height: 3.45,
    },
    storeCool: {
      modelUrl: 'models/bldg_store_cool.glb',
      textureUrl: 'textures/buildings/bldg_store_cool.jpg',
      emissiveUrl: 'textures/buildings/bldg_store_cool_emissive.jpg',
      height: 3.45,
    },
  },

  // 音效系統（Web Audio 即時合成＋預留 BGM 介面）
  audio: {
    masterVolume: 0.72, // 主音量（0~1）
    sfxVolume: 0.9, // 音效匯流排音量
    bgmVolume: 0.45, // BGM 匯流排音量
    bgmDuckRatio: 0.35, // 暫停／升級選卡時 BGM 壓低比例
    levelUpLaughUrl: 'audio/levelup_laugh.mp3', // 升級時奶蛙大笑音效
    levelUpLaughVolume: 0.9, // 升級大笑音量（相對 SFX 匯流排）
    // 節流冷卻（毫秒）：避免散射／貫穿／大量同時擊殺造成相位疊加爆音
    throttleMs: {
      hit: 36,
      ricochet: 65,
      death: 52,
      orbitHit: 68,
      chainZap: 90,
      ram: 120,
      lifesteal: 260,
      step: 140,
      zombieGroan: 1100,
    },
    // 殭屍低吼（全域單聲道排程，無論場上幾百隻殭屍，同時最多只出 1 聲，幾乎不吃效能）
    zombieVoice: {
      maxDist: 16, // 離奶蛙這個距離內的殭屍才會發聲
      minInterval: 1.4, // 屍群包圍時最短間隔（秒）
      maxInterval: 3.6, // 只有幾隻時最長間隔（秒）
    },
  },

  // 多人模式（同 Wi-Fi，最多 4 人，見 docs/PLAN-multiplayer.md）
  multiplayer: {
    maxPlayers: 4,
    // 玩家顏色（同房間不能重複）：紅、橙、黃、綠、藍、靛、紫
    colors: [
      { id: 'red', name: '紅', hex: '#ff4d4d' },
      { id: 'orange', name: '橙', hex: '#ff9a3c' },
      { id: 'yellow', name: '黃', hex: '#ffe14d' },
      { id: 'green', name: '綠', hex: '#4fd66a' },
      { id: 'blue', name: '藍', hex: '#3d8bff' },
      { id: 'indigo', name: '靛', hex: '#5b4bff' },
      { id: 'purple', name: '紫', hex: '#b45cff' },
    ],
    nameMaxLen: 8,
    // 難度與資源隨人數調整（索引 = 人數 - 1）
    scaling: {
      chunkMax: [1, 1.3, 1.6, 1.9],
      wave: [1, 1.35, 1.7, 2.0],
      hpMul: [1, 1.1, 1.2, 1.3],
      behemothHp: [1, 1.4, 1.8, 2.2],
      bossHp: [1, 1.6, 2.2, 2.8], // Boss 血量（已含 hpMul，Game 會除掉避免重複疊乘）
      pickupChance: [1, 1.4, 1.7, 2.0], // 每個新區塊的愛心／閃電生成機率倍率（單人維持 1）
    },
    assistXpRatio: 0.45, // 多人非尾刀且未倒地的隊友拿到的助攻經驗比例（坦克／巨石巨屍全隊 100% 共享）
    // 倒地與救起
    revive: {
      crawlSpeedMul: 0.25, // 倒地爬行速度倍率
      radius: 1.6, // 隊友待在這個距離內就開始救
      times: [3, 5, 7, 9], // 第 1、2、3、4 次起倒地的救人秒數
      decayPerSec: 0.5, // 離開範圍時進度每秒退回多少（0~1）
      twoRescuerMul: 1.6, // 兩人以上一起救的速度倍率
      hpRatio: 0.4, // 救起後回復最大血量的比例
      invulnTime: 2, // 救起後無敵秒數
    },
    levelUpTimeLimit: 7, // 多人選卡限時（秒），超過自動隨機選
    tether: { warnDist: 40, maxDist: 55 }, // 離隊伍中心多遠開始提示／走不出去
    snapshotHz: 20, // 房主廣播狀態的頻率
    inputHz: 30, // 隊友回報自己狀態的頻率
    interestRadius: 48, // 只送玩家周圍這個距離內的殭屍
    reconnectGrace: 30, // 斷線幾秒內回來保留位置
    connectTimeout: 8, // 直連幾秒沒成功就顯示換 Wi-Fi 提示
    stunUrls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'],
  },
} as const;
