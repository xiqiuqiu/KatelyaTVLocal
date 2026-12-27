import {
  formatEpisodeDisplayLabel,
  parseEpisodeIdentity,
  resolveAlignedEpisodeIndex,
} from '@/lib/episode-alignment';

function buildDoupoFixtures() {
  // ruyi: 219 clean main episodes ("第1集" .. "第219集")
  const ruyiTitles = Array.from({ length: 219 }, (_, i) => `第${i + 1}集`);
  const ruyiUrls = ruyiTitles.map(
    (_, i) => `https://ruyi.test/ep-${i + 1}.m3u8`
  );

  // mdzy: 221 episodes with [100]总集篇上 and [101]总集篇下 inserted after 第100集
  const mdzyTitles = [
    ...Array.from({ length: 100 }, (_, i) => `第${i + 1}集`),
    '总集篇上',
    '总集篇下',
    ...Array.from({ length: 119 }, (_, i) => `第${i + 101}集`),
  ];
  const mdzyUrls = mdzyTitles.map(
    (_, i) => `https://mdzy.test/ep-${i + 1}.m3u8`
  );

  // zy360: 224 episodes with 5 real upstream duplicates matching live data:
  // [109]第110话+[110]第110集, [111]第111话+[112]第111集,
  // [113]第112话+[114]第112集, [123]第121话+[124]第121集,
  // [125]第122话+[126]第122话
  const zy360Titles: string[] = [];
  for (let ep = 1; ep <= 219; ep++) {
    if (ep === 110 || ep === 111 || ep === 112 || ep === 121) {
      zy360Titles.push(`第${ep}话`, `第${ep}集`);
    } else if (ep === 122) {
      zy360Titles.push('第122话', '第122话');
    } else if (ep <= 122) {
      zy360Titles.push(`第${ep}话`);
    } else {
      zy360Titles.push(`第${ep}集`);
    }
  }
  const zy360Urls = zy360Titles.map(
    (_, i) => `https://zy360.test/ep-${i + 1}.m3u8`
  );

  return {
    ruyi: { titles: ruyiTitles, urls: ruyiUrls },
    mdzy: { titles: mdzyTitles, urls: mdzyUrls },
    zy360: { titles: zy360Titles, urls: zy360Urls },
  };
}

function isSameLogicalEpisode(
  srcLabel: string,
  srcCount: number,
  dstLabel: string,
  dstCount: number
): boolean {
  const srcId = parseEpisodeIdentity(srcLabel, srcCount);
  const dstId = parseEpisodeIdentity(dstLabel, dstCount);
  if (srcId.kind !== dstId.kind) return false;
  if (srcId.kind === 'movie') return true;
  if (srcId.kind === 'main' && dstId.kind === 'main') {
    return srcId.number === dstId.number && srcId.part === dstId.part;
  }
  if (srcId.kind === 'date' && dstId.kind === 'date') {
    return srcId.date === dstId.date && srcId.part === dstId.part;
  }
  return Boolean(
    'token' in srcId &&
      'token' in dstId &&
      srcId.token &&
      srcId.token === dstId.token
  );
}

describe('parseEpisodeIdentity', () => {
  it('classifies special/extra labels before main-number and date extraction', () => {
    expect(parseEpisodeIdentity('番外1', 20)).toMatchObject({
      kind: 'special',
      number: 1,
      part: '',
    });
    expect(parseEpisodeIdentity('总集篇上', 221)).toMatchObject({
      kind: 'special',
      token: '总集篇上',
      part: 'up',
    });
    expect(parseEpisodeIdentity('总集篇下', 221)).toMatchObject({
      kind: 'special',
      token: '总集篇下',
      part: 'down',
    });
    expect(parseEpisodeIdentity('第20261123期特别加更', 18)).toMatchObject({
      kind: 'special',
    });
    expect(parseEpisodeIdentity('20261121游戏特辑', 22)).toMatchObject({
      kind: 'special',
    });
    expect(parseEpisodeIdentity('电影解说', 1)).toMatchObject({
      kind: 'special',
    });
    expect(parseEpisodeIdentity('SP01', 12)).toMatchObject({
      kind: 'special',
      number: 1,
    });
    expect(parseEpisodeIdentity('OVA2', 12)).toMatchObject({
      kind: 'special',
      number: 2,
    });
  });

  it('extracts split-part suffixes so 上/中/下 never cross-match', () => {
    expect(parseEpisodeIdentity('第01集上', 10)).toMatchObject({
      kind: 'main',
      number: 1,
      part: 'up',
    });
    expect(parseEpisodeIdentity('第01集（下）', 10)).toMatchObject({
      kind: 'main',
      number: 1,
      part: 'down',
    });
    expect(parseEpisodeIdentity('20261121期中', 10)).toMatchObject({
      kind: 'date',
      date: '20261121',
      part: 'mid',
    });
  });

  it('parses main episodes including total-episode annotations and trailing tags', () => {
    expect(parseEpisodeIdentity('第14集【总第138集】', 40)).toMatchObject({
      kind: 'main',
      number: 14,
      totalNumber: 138,
      part: '',
    });
    expect(parseEpisodeIdentity('第76集完结', 208)).toMatchObject({
      kind: 'main',
      number: 76,
      part: '',
    });
    expect(parseEpisodeIdentity('EP05', 12)).toMatchObject({
      kind: 'main',
      number: 5,
      part: '',
    });
    expect(parseEpisodeIdentity('001话', 12)).toMatchObject({
      kind: 'main',
      number: 1,
      part: '',
    });
  });

  it('classifies single-episode movie labels only when totalCount === 1', () => {
    expect(parseEpisodeIdentity('正片', 1)).toMatchObject({ kind: 'movie' });
    expect(parseEpisodeIdentity('HD中字', 1)).toMatchObject({ kind: 'movie' });
    expect(parseEpisodeIdentity('蓝光国语', 1)).toMatchObject({
      kind: 'movie',
    });
    expect(parseEpisodeIdentity('正片', 2)).toMatchObject({ kind: 'unknown' });
  });
});

describe('resolveAlignedEpisodeIndex real-world fixtures', () => {
  it('aligns 斗破苍穹年番 across zy360 (224 w/ duplicates), mdzy (221 w/ 总集篇上/下), and ruyi (219) with 0 wrong episodes', () => {
    const { ruyi, mdzy, zy360 } = buildDoupoFixtures();
    expect(zy360.titles).toHaveLength(224);
    expect(mdzy.titles).toHaveLength(221);
    expect(ruyi.titles).toHaveLength(219);
    expect(zy360.titles[109]).toBe('第110话');
    expect(zy360.titles[110]).toBe('第110集');
    expect(zy360.titles[125]).toBe('第122话');
    expect(zy360.titles[126]).toBe('第122话');
    expect(zy360.titles[223]).toBe('第219集');

    // Rescues index-shifted 第219集 (zy360[223] -> ruyi[218] and mdzy[220])
    expect(
      resolveAlignedEpisodeIndex({
        currentEpisodeIndex: 223,
        currentEpisodeTitles: zy360.titles,
        targetEpisodeCount: ruyi.urls.length,
        targetEpisodes: ruyi.urls,
        targetEpisodeTitles: ruyi.titles,
      })
    ).toEqual({ targetEpisodeIndex: 218, method: 'main-aligned-shifted' });

    expect(
      resolveAlignedEpisodeIndex({
        currentEpisodeIndex: 223,
        currentEpisodeTitles: zy360.titles,
        targetEpisodeCount: mdzy.urls.length,
        targetEpisodes: mdzy.urls,
        targetEpisodeTitles: mdzy.titles,
      })
    ).toEqual({ targetEpisodeIndex: 220, method: 'main-aligned-shifted' });

    // Duplicate disambiguation: exact normalized match prefers [110]第110集 over [109]第110话
    expect(
      resolveAlignedEpisodeIndex({
        currentEpisodeIndex: 109, // ruyi "第110集"
        currentEpisodeTitles: ruyi.titles,
        targetEpisodeCount: zy360.urls.length,
        targetEpisodes: zy360.urls,
        targetEpisodeTitles: zy360.titles,
      })
    ).toEqual({
      targetEpisodeIndex: 110,
      method: 'main-duplicate-disambiguated',
    });

    // Duplicate disambiguation: identical pure main duplicates ([125]第122话 + [126]第122话) pick last occurrence
    expect(
      resolveAlignedEpisodeIndex({
        currentEpisodeIndex: 121, // ruyi "第122集"
        currentEpisodeTitles: ruyi.titles,
        targetEpisodeCount: zy360.urls.length,
        targetEpisodes: zy360.urls,
        targetEpisodeTitles: zy360.titles,
      })
    ).toEqual({
      targetEpisodeIndex: 126,
      method: 'main-duplicate-disambiguated',
    });

    // Special recap ("总集篇上") NEVER lands on main episode ("第101集")
    expect(
      resolveAlignedEpisodeIndex({
        currentEpisodeIndex: 100, // mdzy "总集篇上"
        currentEpisodeTitles: mdzy.titles,
        targetEpisodeCount: ruyi.urls.length,
        targetEpisodes: ruyi.urls,
        targetEpisodeTitles: ruyi.titles,
      })
    ).toEqual({ targetEpisodeIndex: null, method: 'unmatched-safe-reject' });

    // Exhaustive 0-wrong-episode invariant across every episode of all 3 sources
    const sources = [ruyi, mdzy, zy360];
    let wrongCount = 0;
    for (const src of sources) {
      for (const dst of sources) {
        if (src === dst) continue;
        for (let i = 0; i < src.titles.length; i++) {
          const res = resolveAlignedEpisodeIndex({
            currentEpisodeIndex: i,
            currentEpisodeTitles: src.titles,
            targetEpisodeCount: dst.urls.length,
            targetEpisodes: dst.urls,
            targetEpisodeTitles: dst.titles,
          });
          if (res.targetEpisodeIndex !== null) {
            const ok = isSameLogicalEpisode(
              src.titles[i],
              src.titles.length,
              dst.titles[res.targetEpisodeIndex],
              dst.titles.length
            );
            if (!ok) {
              wrongCount += 1;
            }
          }
        }
      }
    }
    expect(wrongCount).toBe(0);
  });

  it('aligns 凡人修仙传 (208 vs 206) and prevents 虚天战纪上/下 cross-matching', () => {
    const bfzyTitles = Array.from({ length: 206 }, (_, i) => `第${i + 1}集`);
    const mdzyTitles = [
      ...Array.from({ length: 124 }, (_, i) => `第${i + 1}集`),
      '虚天战纪',
      '虚天战纪下',
      ...Array.from({ length: 82 }, (_, i) => `第${i + 125}集`),
    ];
    const aqyTitles = [
      ...Array.from({ length: 125 }, (_, i) => `第${i + 1}集`),
      '虚天战纪上',
      '虚天战纪下',
      ...Array.from({ length: 81 }, (_, i) => `第${i + 126}集`),
    ];
    const jinyingTitles = [
      ...Array.from({ length: 75 }, (_, i) => `第${i + 1}集`),
      '第76集完结',
      '第77集星海飞驰篇',
      ...Array.from({ length: 48 }, (_, i) => `第${i + 78}集`),
      '虚天战纪下',
      '虚天战纪上',
      ...Array.from({ length: 81 }, (_, i) => `第${i + 126}集`),
    ];

    expect(mdzyTitles).toHaveLength(208);
    expect(bfzyTitles).toHaveLength(206);

    // mdzy[207]("第206集") -> bfzy[205]("第206集")
    expect(
      resolveAlignedEpisodeIndex({
        currentEpisodeIndex: 207,
        currentEpisodeTitles: mdzyTitles,
        targetEpisodeCount: bfzyTitles.length,
        targetEpisodeTitles: bfzyTitles,
      })
    ).toEqual({ targetEpisodeIndex: 205, method: 'main-aligned-shifted' });

    // jinyingzy[75]("第76集完结") -> bfzy[75]("第76集")
    expect(
      resolveAlignedEpisodeIndex({
        currentEpisodeIndex: 75,
        currentEpisodeTitles: jinyingTitles,
        targetEpisodeCount: bfzyTitles.length,
        targetEpisodeTitles: bfzyTitles,
      })
    ).toEqual({ targetEpisodeIndex: 75, method: 'main-exact-same-idx' });

    // mdzy[125]("虚天战纪下") -> aqy[126]("虚天战纪下"), NEVER aqy[125]("虚天战纪上")
    expect(
      resolveAlignedEpisodeIndex({
        currentEpisodeIndex: 125,
        currentEpisodeTitles: mdzyTitles,
        targetEpisodeCount: aqyTitles.length,
        targetEpisodeTitles: aqyTitles,
      })
    ).toEqual({ targetEpisodeIndex: 126, method: 'special-exact-token' });

    // mdzy[124]("虚天战纪") -> bfzy (missing) safely rejects
    expect(
      resolveAlignedEpisodeIndex({
        currentEpisodeIndex: 124,
        currentEpisodeTitles: mdzyTitles,
        targetEpisodeCount: bfzyTitles.length,
        targetEpisodeTitles: bfzyTitles,
      })
    ).toEqual({ targetEpisodeIndex: null, method: 'unmatched-safe-reject' });
  });

  it('aligns 奔跑吧·大湾区篇 by date while safely rejecting ambiguous date multiples and specials', () => {
    const zy360Titles = [
      '第20261019期直播回放',
      '第20261121期',
      '第20261123期特别加更',
      '第20261128期',
    ];
    const ruyiTitles = ['20261121', '20261128', '20261205'];
    const lziTitles = ['20261121', '20261123特别加更', '20261128'];
    const bfzyTitles = [
      '20261121第1期',
      '20261121熟人局',
      '20261121游戏特辑',
      '20261121猴嗨森篇',
      '20261128第2期',
    ];

    // zy360[1]("第20261121期") -> ruyi[0]("20261121")
    expect(
      resolveAlignedEpisodeIndex({
        currentEpisodeIndex: 1,
        currentEpisodeTitles: zy360Titles,
        targetEpisodeCount: ruyiTitles.length,
        targetEpisodeTitles: ruyiTitles,
      })
    ).toEqual({ targetEpisodeIndex: 0, method: 'date-aligned' });

    // ruyi[0]("20261121") -> bfzy has 3 date entries for 20261121 -> ambiguous, NEVER guess!
    expect(
      resolveAlignedEpisodeIndex({
        currentEpisodeIndex: 0,
        currentEpisodeTitles: ruyiTitles,
        targetEpisodeCount: bfzyTitles.length,
        targetEpisodeTitles: bfzyTitles,
      })
    ).toEqual({ targetEpisodeIndex: null, method: 'ambiguous' });

    // ruyi[1]("20261128") -> bfzy[4]("20261128第2期") unique date match works
    expect(
      resolveAlignedEpisodeIndex({
        currentEpisodeIndex: 1,
        currentEpisodeTitles: ruyiTitles,
        targetEpisodeCount: bfzyTitles.length,
        targetEpisodeTitles: bfzyTitles,
      })
    ).toEqual({ targetEpisodeIndex: 4, method: 'date-aligned' });

    // lzi[1]("20261123特别加更") -> ruyi safely rejects (special never matches regular date)
    expect(
      resolveAlignedEpisodeIndex({
        currentEpisodeIndex: 1,
        currentEpisodeTitles: lziTitles,
        targetEpisodeCount: ruyiTitles.length,
        targetEpisodeTitles: ruyiTitles,
      })
    ).toEqual({ targetEpisodeIndex: null, method: 'unmatched-safe-reject' });
  });

  it('aligns 哪吒之魔童闹海 movie labels (正片 vs HD中字) while rejecting 电影解说', () => {
    expect(
      resolveAlignedEpisodeIndex({
        currentEpisodeIndex: 0,
        currentEpisodeTitles: ['正片'],
        targetEpisodeCount: 1,
        targetEpisodeTitles: ['HD中字'],
      })
    ).toEqual({ targetEpisodeIndex: 0, method: 'movie-1to1' });

    expect(
      resolveAlignedEpisodeIndex({
        currentEpisodeIndex: 0,
        currentEpisodeTitles: ['正片'],
        targetEpisodeCount: 1,
        targetEpisodeTitles: ['电影解说'],
      })
    ).toEqual({ targetEpisodeIndex: null, method: 'unmatched-safe-reject' });
  });

  it('prevents 番外1 from matching 第1集 and prevents 上 from matching 下', () => {
    expect(
      resolveAlignedEpisodeIndex({
        currentEpisodeIndex: 0,
        currentEpisodeTitles: ['番外1'],
        targetEpisodeCount: 2,
        targetEpisodeTitles: ['第1集', '第2集'],
      })
    ).toEqual({ targetEpisodeIndex: null, method: 'unmatched-safe-reject' });

    expect(
      resolveAlignedEpisodeIndex({
        currentEpisodeIndex: 0,
        currentEpisodeTitles: ['第01集上', '第01集下'],
        targetEpisodeCount: 1,
        targetEpisodeTitles: ['第01集下'],
      })
    ).toEqual({ targetEpisodeIndex: null, method: 'main-missing' });
  });

  it('gracefully falls back to raw index check when titles are missing or length-mismatched', () => {
    const targetUrls = [
      'https://cdn.test/1.m3u8',
      '   ',
      'https://cdn.test/3.m3u8',
    ];

    // Missing target titles -> index fallback respects sparse blank URL check
    expect(
      resolveAlignedEpisodeIndex({
        currentEpisodeIndex: 2,
        currentEpisodeTitles: ['第1集', '第2集', '第3集'],
        targetEpisodeCount: targetUrls.length,
        targetEpisodes: targetUrls,
        targetEpisodeTitles: undefined,
      })
    ).toEqual({ targetEpisodeIndex: 2, method: 'index-fallback' });

    expect(
      resolveAlignedEpisodeIndex({
        currentEpisodeIndex: 1,
        currentEpisodeTitles: ['第1集', '第2集', '第3集'],
        targetEpisodeCount: targetUrls.length,
        targetEpisodes: targetUrls,
        targetEpisodeTitles: ['第1集'], // mismatched length
      })
    ).toEqual({ targetEpisodeIndex: null, method: 'missing-no-titles' });
  });
});

describe('formatEpisodeDisplayLabel', () => {
  it('formats meaningful episode labels compactly and falls back to 1-based index when empty', () => {
    expect(formatEpisodeDisplayLabel('第219集', 223)).toBe('第219集');
    expect(formatEpisodeDisplayLabel('总集篇上', 100)).toBe('总集篇上');
    expect(formatEpisodeDisplayLabel('20261121', 0)).toBe('20261121');
    expect(formatEpisodeDisplayLabel('番外1', 5)).toBe('番外1');
    expect(formatEpisodeDisplayLabel('正片', 0)).toBe('正片');
    expect(formatEpisodeDisplayLabel('  第10集  ', 9)).toBe('第10集');
    expect(formatEpisodeDisplayLabel('01', 0)).toBe('1');
    expect(formatEpisodeDisplayLabel('007', 6)).toBe('7');
    expect(formatEpisodeDisplayLabel('', 4)).toBe('5');
    expect(formatEpisodeDisplayLabel('   ', 4)).toBe('5');
    expect(formatEpisodeDisplayLabel(null, 4)).toBe('5');
    expect(formatEpisodeDisplayLabel(undefined, 4)).toBe('5');
  });
});
