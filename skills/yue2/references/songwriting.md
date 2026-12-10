# YuE2 songwriting and vocal diction

Use this guide for vocal tracks, lyrics revisions, or requests that depend on clear pronunciation. The YuE2 paper's main generation benchmark uses Chinese- and English-labeled prompts. The authors also publish curated examples in languages including Korean, Japanese, Spanish, and Russian. Check the requested language, line, and voice on the actual runtime and model with a short render. [YuE2 evaluation](https://arxiv.org/html/2609.33757v1#S4.SS1), [Official demo catalog](https://map-yue2.github.io/#genre-explorer), [Demo metadata](https://map-yue2.github.io/data/cases.js)

## Plan the song

1. Identify the song's purpose, singer's point of view, audience, language or region, and emotional turn. Preserve any lyrics or required names the user supplied. Confirm an unusual name's reading with the user when it matters to the result.
2. Compose a short hook the singer can repeat naturally. Give the verse a concrete scene or action that makes the hook mean something. For a longer song, let the next verse introduce a new detail or consequence. Use a bridge only when it adds a turn. Choose end sounds that fit the meaning and ordinary word order. [Writing from the title](https://online.berklee.edu/takenote/simple-tools-for-writing-from-the-title/), [Developing lyric detail](https://online.berklee.edu/takenote/common-lyric-writing-roadblocks-and-ways-to-overcome-them/)
3. Decide where the arrangement changes. For example, sketch a close vocal and repeating guitar figure in the verse, then let the bass and drums open up under the hook. Put the related sound and arrangement cues in `style` and put the words under section tags such as `[Verse]` and `[Chorus]` in `lyrics`. Keep a preview focused on one section or a short verse-to-chorus transition. [YuE2 style, lyrics, and planning](https://github.com/multimodal-art-projection/YuE/blob/main/docs/generation.md#style-lyrics-and-planning)
4. Speak the draft naturally, then say or sing it over the planned pulse. Mark each phrase's stressed or important words, its breath, and any sustained vowels. When two lines share a melody, compare the actual sung units and their emphasis. Shorten crowded lines and keep the hook comfortable at the intended tempo. [Lyric phrasing at Berklee](https://college.berklee.edu/news/2273/berklee-riffs-natural-music-in-language), [Vocal rhythm and articulation](https://www.nats.org/_Library/JOS_On_Point/JOS-075-4-2019-477_-_Collab_Corner_Art_and_Skills_of_Learning_New_Music_-_Shelton.pdf)

The OpenSkill command generates audio directly with `cot=off`. When the task calls for a specific melody, harmony, or editable score, the upstream `melody` and `full` planning modes can use ABC notation. The paper's same-checkpoint listening comparison favored symbolic planning for overall quality and musicality. Use the documentation for the selected upstream runtime and audition the resulting performance, since score timing and note lengths are conditioning cues. [YuE2 planning study](https://arxiv.org/html/2609.33757v1#S4.SS2), [Upstream score controls](https://github.com/multimodal-art-projection/YuE/blob/main/docs/generation.md#what-the-score-controls), [audio.cpp ABC conditioning](https://github.com/0xShug0/audio.cpp/blob/v0.9.8/docs/models/yue2.md#abc-conditioning)

When adapting words to a specific melody, sketch the syllable-to-note mapping in your working notes. Mark any syllable held across multiple notes, the vowel to sustain, the consonant release, and the next breath. Use the mapping to review phrasing and listen for alignment after rendering. [Upstream lyric alignment guide](https://github.com/multimodal-art-projection/YuE/blob/e76a8753dcd23358726e7b59f4a014498e8895c6/skills/yue2-music/references/abc-editing.md#lyrics-syllables-and-phonemes)

## Review pronunciation by language

Use the intended sung language and dialect in `style` and natural spelling in `lyrics`. The documented request accepts sung text. Keep IPA, romanization, dictionary readings, and other pronunciation notes in the working draft. Use them to check the recording and to choose a natural wording change for a new test. [YuE2 request and score controls](https://github.com/multimodal-art-projection/YuE/blob/main/docs/generation.md#what-the-score-controls)

| Language | Check before sending the lyrics |
| --- | --- |
| English | Speak the line and mark word stress. Try to give the important stressed vowel a clear beat or longer note, with space for neighboring consonants. Check ambiguous words in context, such as `record` in “keep a record” and “record the rain.” [Berklee lyric phrasing](https://college.berklee.edu/news/2273/berklee-riffs-natural-music-in-language) |
| Korean | Start with standard Hangul and natural spacing. Say particles and endings with the words they attach to, and check consonant endings and liaison across syllables. For example, `꽃을` is normally pronounced `[꼬츨]`. Keep the written form in the baseline lyric and audition the whole phrase. [National Institute of Korean Language pronunciation rules](https://www.korean.go.kr/kornorms/regltn/regltnView.do?regltn_code=0002) |
| Mandarin | Use Hanzi in the user's preferred script and give characters with multiple readings enough context. For example, `银行` and `前行` suggest different readings of `行`. Check the sung hook with a fluent listener when the melody makes a word ambiguous. Keep pinyin with tone marks as a pronunciation aid for the review. [Mandarin readings in context](https://www.moe.gov.cn/jyb_xxgk/xxgk_jyta/jyta_yxs/202205/t20220527_631315.html), [Research on tone and melody](https://www.pala.ac.uk/uploads/2/5/1/0/25105678/ling_wang-chen.pdf) |
| Cantonese | Use Cantonese wording and specify Cantonese in `style`. Have a fluent listener check relative pitch across neighboring syllables in the hook, since tone and tune interact in Cantopop. Use a short local trial to establish how the selected YuE2 configuration renders the language. [Cantonese tone–melody study](https://www.isca-archive.org/tal_2006/ho06_tal.html) |
| Japanese | Use natural kanji and kana. Check ambiguous names against the intended reading. Estimate phrase length in morae, including `ん`, small `っ`, and the second mora of a long vowel. If a name comes out wrong, test its expected kana reading in a separate take. [Japan Foundation pronunciation notes](https://classroomresources.sydney.jpf.go.jp/jpfmedia/Teacher%27s%20notes%20on%20mora.pdf) |
| Spanish | Keep ordinary spelling, written accents, and `ñ`. Check the stressed vowel and whether adjacent vowels are heard as one syllable or two when sung. Use a natural phrase in the requested regional variety. [Real Academia Española on stress and vowel sequences](https://www.rae.es/diccionario-estudiante/docs/ortografia.pdf) |

For another language, start with standard orthography and check the intended reading of the hook and names with a language reference or fluent speaker. For a bilingual song, assign each language to a clear phrase or section and audition both sides of the transition. If translating lyrics for an existing melody, preserve the meaning and hook, then rewrite each line around the available stress, tone, timing, and breath. [Research on singable translation for tonal languages](https://arxiv.org/abs/2203.13420)

## Audition and revise

1. Render a baseline with natural lyrics, a fixed seed, and enough seconds for the entire test phrase. Hear whether the singer delivers the words in order, whether names and key vowels are intelligible, and whether the hook lands without rushed words or awkward breaths. If playback is unavailable, report that pronunciation still needs an audition.
2. For a diction problem, make one change per comparison. Spell out a number or initialism as the singer should say it, use context that makes a reading unambiguous, or replace a crowded phrase with a natural equivalent if the user permits edits. Use a separate request for an experimental spelling or reading and keep the approved lyric text for delivery.
3. Keep the seed, runtime, model, duration, and generation profile steady for the wording comparison. If the words are clear and the musical take is weak, try another seed or change one arrangement cue. Choose the take that preserves the required words and best delivers the hook, phrasing, and emotional change. Keep the effective request and WAV for the chosen take. [Request fields and result metadata](prompting.md#render-and-revise)

## Worked example

This Korean pop preview puts a concrete scene in two verse lines and gives the chorus one short request to repeat. Use it as a draft to audition on the selected setup.

```json
{
  "style": "Korean acoustic pop, intimate clear lead vocal, soft guitar pulse under the verse, warm bass and brushed drums entering in the chorus, moderate tempo",
  "lyrics": "[Verse]\n막차가 떠난 밤에\n차가운 컵을 쥐고\n\n[Chorus]\n창가에 불을 켜 줘\n내가 길을 찾게\n창가에 불을 켜 줘",
  "seed": 73,
  "seconds": 25
}
```

Listen for whether `창가에 불을 켜 줘` is easy to catch on the first pass and whether `내가 길을 찾게` fits a single breath. If the phrase gets crowded, try a sparser backing cue or a shorter line in a separate take. Keep the central request intact.
