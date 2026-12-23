(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.BendanGestures = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const SECRET_GESTURES = [
    { id: 'ear-touch', title: '轻摸左耳垂', hint: '自然地用任意一只手轻触一下自己的左耳垂', difficulty: '适中' },
    { id: 'tap-twice', title: '食指轻敲两下', hint: '用食指在桌面、大腿或手机背面有节奏地轻敲两下', difficulty: '适中' },
    { id: 'cross-arms', title: '双手交叉抱胸', hint: '将双臂交叉抱在胸前，保持大约三秒后再放下', difficulty: '容易' },
    { id: 'bridge-nose', title: '轻推鼻梁', hint: '用食指或中指轻推一下鼻梁（类似推眼镜的动作）', difficulty: '隐蔽' },
    { id: 'chin-rest', title: '左手托下巴', hint: '摆出思考状，用左手托住下巴停留两秒以上', difficulty: '容易' },
    { id: 'double-blink', title: '缓慢连眨两下眼', hint: '看向对方方向时，刻意缓慢地连续眨眼两次', difficulty: '隐蔽' },
    { id: 'collar-fix', title: '整理衣领或袖口', hint: '低头或平视时顺手拉一下自己的衣领或袖口', difficulty: '隐蔽' },
    { id: 'clasp-hands', title: '双手十指交叉', hint: '把双手十指交叉握在一起放在身前或桌上', difficulty: '容易' },
    { id: 'cough-look-up', title: '轻咳并抬头看天花板', hint: '轻轻清一下嗓子，同时眼神向上瞟一下天花板', difficulty: '搞怪' },
    { id: 'rub-neck', title: '右手揉后颈', hint: '装作有点累的样子，用右手轻轻揉一下后颈', difficulty: '适中' },
    { id: 'phone-flip', title: '将手机背面朝上扣放', hint: '把手机屏幕朝下扣放在桌上或腿上停留三秒', difficulty: '适中' },
    { id: 'thumb-ring', title: '右手大拇指按虎口', hint: '用右手大拇指轻轻按压左手虎口位置', difficulty: '隐蔽' },
    { id: 'stretch-shoulders', title: '耸一下双肩', hint: '在说话或倾听时自然地耸一下双肩', difficulty: '容易' },
    { id: 'eyebrow-raise', title: '挑眉并点头', hint: '听别人发言时挑起眉毛并轻轻点一下头', difficulty: '隐蔽' },
    { id: 'finger-snap-fake', title: '搓动大拇指和食指', hint: '把大拇指和食指指腹轻轻来回搓动两下', difficulty: '隐蔽' },
    { id: 'hand-on-shoulder', title: '左手搭右肩', hint: '用左手轻轻拍一下或搭在自己的右肩上', difficulty: '搞怪' },
    { id: 'sip-air', title: '抿嘴并深吸一口气', hint: '抿住嘴唇，明显地用鼻子深吸一口气再缓缓呼出', difficulty: '适中' },
    { id: 'hair-sweep', title: '拨弄一下额前头发', hint: '用手顺手拨一下额前或耳边的头发（没刘海就摸额头）', difficulty: '容易' },
    { id: 'wrist-check', title: '假装看手腕时间', hint: '抬起左手看一眼手腕内侧，假装在看手表', difficulty: '搞怪' },
    { id: 'clap-once', title: '轻拍一下大腿', hint: '像是突然想到什么一样，单手轻拍一下自己的大腿', difficulty: '容易' },
  ];

  function getRandomGesture(excludeId) {
    const pool = excludeId
      ? SECRET_GESTURES.filter((g) => g.id !== excludeId)
      : SECRET_GESTURES;
    const list = pool.length > 0 ? pool : SECRET_GESTURES;
    return list[Math.floor(Math.random() * list.length)];
  }

  return { SECRET_GESTURES, getRandomGesture };
});
