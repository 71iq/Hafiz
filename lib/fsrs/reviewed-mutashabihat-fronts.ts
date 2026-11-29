// Word boundaries are in the target's Uthmani text. Context-only decisions leave its answer intact.
type ReviewedFront = {
  /** Exclusive end of the cue, in Uthmani words from the start of the ayah. */
  words?: number;
  /** The number of leading words omitted for an interior cue. */
  skipWords?: number;
  previousAyah: boolean;
};
export const reviewedFronts: Readonly<Record<string, ReviewedFront>> = {
  "nq-sim-04af8dbcf57426:1": { words: 3, previousAyah: false }, // 2:161
  "nq-sim-52a774622a14c7:0": { words: 4, previousAyah: true }, // 2:13
  "nq-sim-52a774622a14c7:1": { words: 4, previousAyah: true }, // 2:91
  "nq-sim-9680fab8f6040e:1": { words: 5, previousAyah: false }, // 7:19
  "nq-sim-132571eddfe5e2:6": { previousAyah: false }, // 64:10
  "nq-sim-a19a5c2177427c:2": { previousAyah: false }, // 10:94
  "nq-sim-3be4b1d17fc85e:5": { words: 5, previousAyah: true }, // 27:26
  "nq-sim-4ec8a9a74bb1c8:0": { words: 3, previousAyah: true }, // 3:21
  "nq-sim-4cbb4e99e1706f:0": { words: 4, previousAyah: false }, // 3:55
  "nq-sim-579498bed0ca65:1": { words: 3, previousAyah: true }, // 3:98
  "nq-sim-29c8f7a40df2d2:3": { words: 2, previousAyah: true }, // 4:171
  "nq-sim-86bab0a3a3c5f4:1": { words: 2, previousAyah: true }, // 4:109
  "nq-sim-03f6a266cff6ed:2": { previousAyah: false }, // 31:20
  "nq-sim-0ce0546cfd569b:0": { words: 2, previousAyah: true }, // 9:98
  "nq-sim-0ce0546cfd569b:1": { words: 2, previousAyah: true }, // 9:99
  "nq-sim-10c0e0b0793d64:0": { words: 2, previousAyah: true }, // 5:27
  "nq-sim-10c0e0b0793d64:1": { words: 2, previousAyah: true }, // 7:175
  "nq-sim-10c0e0b0793d64:2": { words: 2, previousAyah: true }, // 10:71
  "nq-sim-10c0e0b0793d64:3": { words: 2, previousAyah: true }, // 26:69
  "nq-sim-11326ceb1c1778:1": { previousAyah: false }, // 52:20
  "nq-sim-1334a9c3f85b49:0": { words: 4, previousAyah: true }, // 5:17
  "nq-sim-1334a9c3f85b49:1": { words: 4, previousAyah: true }, // 5:72
  "nq-sim-1334a9c3f85b49:2": { words: 4, previousAyah: true }, // 5:73
  "nq-sim-167bffcbc3e528:0": { previousAyah: false }, // 2:3
  "nq-sim-167bffcbc3e528:1": { previousAyah: false }, // 8:3
  "nq-sim-167bffcbc3e528:2": { previousAyah: false }, // 22:35
  "nq-sim-167bffcbc3e528:3": { previousAyah: false }, // 28:54
  "nq-sim-167bffcbc3e528:4": { previousAyah: false }, // 32:16
  "nq-sim-167bffcbc3e528:5": { previousAyah: false }, // 42:38
  "nq-sim-17c3b1d2787ff6:0": { previousAyah: false }, // 23:19
  "nq-sim-1bfbf1aa80a42b:1": { previousAyah: false }, // 16:116
  "nq-sim-20c57af11683d5:6": { previousAyah: false }, // 18:15
  "nq-sim-270275dd55b474:1": { previousAyah: false }, // 17:98
  "nq-sim-297575047699fc:0": { previousAyah: false }, // 10:35
  "nq-sim-2deec332a91aaf:0": { previousAyah: false }, // 6:90
  "nq-sim-2deec332a91aaf:1": { previousAyah: false }, // 12:104
  "nq-sim-3addba047e81b5:0": { previousAyah: false }, // 35:32
  "nq-sim-3addba047e81b5:1": { previousAyah: false }, // 42:22
  "nq-sim-40c0752aff8802:0": { previousAyah: false }, // 36:35
  "nq-sim-40c0752aff8802:1": { previousAyah: false }, // 36:73
  "nq-sim-431e14cf4fd399:0": { words: 2, previousAyah: true }, // 36:63
  "nq-sim-431e14cf4fd399:1": { words: 2, previousAyah: true }, // 55:43
  "nq-sim-44318963b55cf1:0": { previousAyah: false }, // 38:25
  "nq-sim-455d55bf5f9d25:0": { words: 7, previousAyah: true }, // 20:130
  "nq-sim-455d55bf5f9d25:1": { words: 7, previousAyah: true }, // 50:39
  "nq-sim-45e74e120101a0:0": { skipWords: 5, words: 7, previousAyah: false }, // 21:76
  "nq-sim-4dd4b2fd7d715d:0": { previousAyah: false }, // 16:78
  "nq-sim-4dd4b2fd7d715d:2": { previousAyah: false }, // 32:9
  "nq-sim-500ead84790e9c:1": { previousAyah: false }, // 3:104
  "nq-sim-500ead84790e9c:10": { previousAyah: false }, // 64:16
  "nq-sim-500ead84790e9c:2": { previousAyah: false }, // 7:8
  "nq-sim-500ead84790e9c:3": { previousAyah: false }, // 7:157
  "nq-sim-500ead84790e9c:4": { previousAyah: false }, // 9:88
  "nq-sim-500ead84790e9c:5": { previousAyah: false }, // 23:102
  "nq-sim-500ead84790e9c:6": { previousAyah: false }, // 24:51
  "nq-sim-500ead84790e9c:7": { previousAyah: false }, // 30:38
  "nq-sim-500ead84790e9c:9": { previousAyah: false }, // 59:9
  "nq-sim-53a7bdd74c578e:1": { previousAyah: false }, // 70:4
  "nq-sim-56efff96d37daa:0": { words: 5, previousAyah: true }, // 8:13
  "nq-sim-56efff96d37daa:1": { words: 5, previousAyah: true }, // 59:4
  "nq-sim-574b0ced1d711f:1": { skipWords: 3, words: 6, previousAyah: false }, // 40:73
  "nq-sim-574b0ced1d711f:2": { skipWords: 2, words: 5, previousAyah: false }, // 26:92
  "nq-sim-5dcebe364f3891:1": { previousAyah: false }, // 9:93
  "nq-sim-61e403531dc05d:0": { words: 3, previousAyah: true }, // 11:58
  "nq-sim-61e403531dc05d:1": { words: 3, previousAyah: true }, // 11:94
  "nq-sim-67b6e7a75a051f:0": { previousAyah: false }, // 37:66
  "nq-sim-67b8b53c846cb5:0": { previousAyah: false }, // 10:103
  "nq-sim-67b8b53c846cb5:1": { previousAyah: false }, // 21:88
  "nq-sim-67b8b53c846cb5:2": { previousAyah: false }, // 30:47
  "nq-sim-6b2281132ee4cf:0": { previousAyah: false }, // 22:23
  "nq-sim-6b2281132ee4cf:1": { previousAyah: false }, // 35:33
  "nq-sim-6f9d4023ca139a:0": { words: 2, previousAyah: true }, // 51:24
  "nq-sim-6f9d4023ca139a:1": { words: 2, previousAyah: true }, // 79:15
  "nq-sim-6f9d4023ca139a:2": { words: 2, previousAyah: true }, // 85:17
  "nq-sim-6f9d4023ca139a:3": { words: 2, previousAyah: true }, // 88:1
  "nq-sim-7031acaf077f28:1": { previousAyah: false }, // 36:30
  "nq-sim-70cef50d6e9652:0": { words: 2, previousAyah: true }, // 15:45
  "nq-sim-70cef50d6e9652:1": { words: 2, previousAyah: true }, // 44:51
  "nq-sim-70cef50d6e9652:2": { words: 2, previousAyah: true }, // 51:15
  "nq-sim-70cef50d6e9652:3": { words: 2, previousAyah: true }, // 52:17
  "nq-sim-70cef50d6e9652:4": { words: 2, previousAyah: true }, // 54:54
  "nq-sim-70cef50d6e9652:5": { words: 2, previousAyah: true }, // 77:41
  "nq-sim-71a8f1b1432224:0": { words: 4, previousAyah: true }, // 7:193
  "nq-sim-71a8f1b1432224:1": { words: 4, previousAyah: true }, // 7:198
  "nq-sim-71b276c4636661:1": { previousAyah: false }, // 37:105
  "nq-sim-742bba0afd8ef0:0": { previousAyah: false }, // 20:10
  "nq-sim-742bba0afd8ef0:2": { previousAyah: false }, // 28:29
  "nq-sim-761c68d81847c4:1": { previousAyah: false }, // 17:39
  "nq-sim-7d0576c830de2e:3": { previousAyah: false }, // 7:8
  "nq-sim-910604016fad9e:0": { previousAyah: false }, // 33:45
  "nq-sim-94ddeacacfc2e6:0": { previousAyah: false }, // 2:51
  "nq-sim-94ddeacacfc2e6:1": { previousAyah: false }, // 2:92
  "nq-sim-94dfc7ccac2247:0": { words: 2, previousAyah: true }, // 81:14
  "nq-sim-94dfc7ccac2247:1": { words: 2, previousAyah: true }, // 82:5
  "nq-sim-97e6eb410b3e7a:0": { previousAyah: false }, // 41:8
  "nq-sim-97e6eb410b3e7a:2": { previousAyah: false }, // 95:6
  "nq-sim-99c3ff9a58bd6e:0": { words: 7, previousAyah: true }, // 7:45
  "nq-sim-99c3ff9a58bd6e:1": { words: 7, previousAyah: true }, // 11:19
  "nq-sim-9ede58dcf6be86:0": { previousAyah: false }, // 21:76
  "nq-sim-9f686e7e60c5ec:0": { words: 5, previousAyah: false }, // 2:159
  "nq-sim-9f686e7e60c5ec:1": { words: 6, previousAyah: false }, // 2:174
  "nq-sim-9f737df9659f08:0": { previousAyah: false }, // 59:9
  "nq-sim-9f737df9659f08:1": { previousAyah: false }, // 64:16
  "nq-sim-a46a3a073707ab:1": { previousAyah: false }, // 10:49
  "nq-sim-a5e602301d77dd:0": { previousAyah: false }, // 7:185
  "nq-sim-a5e602301d77dd:1": { previousAyah: false }, // 45:6
  "nq-sim-b303b46b3ba55b:0": { previousAyah: false }, // 10:9
  "nq-sim-b303b46b3ba55b:1": { previousAyah: false }, // 22:56
  "nq-sim-b329f1bcb33f46:1": { previousAyah: false }, // 47:27
  "nq-sim-b43ecae228d203:2": { words: 5, previousAyah: false }, // 4:146
  "nq-sim-b74baa6e46d13b:0": { previousAyah: false }, // 9:94
  "nq-sim-b74baa6e46d13b:1": { previousAyah: false }, // 9:105
  "nq-sim-b7eff8a89023d1:0": { previousAyah: false }, // 42:32
  "nq-sim-b9d2078a45400a:0": { previousAyah: false }, // 16:72
  "nq-sim-b9d2078a45400a:1": { previousAyah: false }, // 29:67
  "nq-sim-be75f3496b30d0:0": { previousAyah: false }, // 31:33
  "nq-sim-be75f3496b30d0:1": { previousAyah: false }, // 35:5
  "nq-sim-bfd6099ff61d87:0": { previousAyah: false }, // 16:96
  "nq-sim-bfd6099ff61d87:1": { previousAyah: false }, // 16:97
  "nq-sim-bfd6099ff61d87:2": { previousAyah: false }, // 29:7
  "nq-sim-bfd6099ff61d87:3": { previousAyah: false }, // 39:35
  "nq-sim-c7ec6f9542be38:0": { previousAyah: false }, // 17:9
  "nq-sim-c7ec6f9542be38:2": { previousAyah: false }, // 18:2
  "nq-sim-cfd0dfadb986d7:1": { previousAyah: false }, // 9:100
  "nq-sim-d0a98aa1d5f599:0": { words: 3, previousAyah: true }, // 6:160
  "nq-sim-d0a98aa1d5f599:1": { words: 3, previousAyah: true }, // 27:89
  "nq-sim-d0a98aa1d5f599:2": { words: 3, previousAyah: true }, // 28:84
  "nq-sim-d59a01a0b1beff:0": { previousAyah: false }, // 51:19
  "nq-sim-f4f2c67e28287b:0": { previousAyah: false }, // 21:109
  "nq-sim-f5cbe4632f6c44:0": { previousAyah: false }, // 2:94
  "nq-sim-f5cbe4632f6c44:1": { previousAyah: false }, // 62:6
  "nq-sim-fea737c4454ad4:0": { previousAyah: false }, // 16:127
};
