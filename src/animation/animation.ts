import { als } from "../async-local-storage";
import { Effect, EffectConfig, Sequence } from "../effects/types";
import { SequencePerThing } from "../services/sequence";
import type { MidiNote } from "../../shared/midi-notes";

/** Add a constant offset to a FloatFunction value. */
function offsetFloatFunction(ff: any, offset: number): any {
    if (!ff || typeof ff !== 'object') return ff;
    const r = JSON.parse(JSON.stringify(ff));
    if (r.const_value) r.const_value.value = (r.const_value.value ?? 0) + offset;
    else if (r.linear) { r.linear.start += offset; r.linear.end += offset; }
    else if (r.sin) { r.sin.min += offset; r.sin.max += offset; }
    else if (r.steps) r.steps.first_step_value = (r.steps.first_step_value ?? 0) + offset;
    else if (r.repeat) r.funcToRepeat = offsetFloatFunction(r.funcToRepeat, offset);
    else if (r.half) { r.f1 = offsetFloatFunction(r.f1, offset); r.f2 = offsetFloatFunction(r.f2, offset); }
    else if (r.comb2) { r.f1 = offsetFloatFunction(r.f1, offset); r.f2 = offsetFloatFunction(r.f2, offset); }
    return r;
}

/** Effect keys whose leading characteristic can be phase-offset, mapped to the FloatFunction field(s). */
const PHASE_FIELDS: Record<string, string[]> = {
    timed_hue: ['offset_factor'],
    position_hue: ['offset_factor'],
    snake_hue: ['offset_factor'],
    timed_brightness: ['mult_factor_increase', 'mult_factor_decrease'],
    position_brightness: ['mult_factor_increase', 'mult_factor_decrease'],
    snake_brightness: ['mult_factor_increase', 'mult_factor_decrease'],
    timed_saturation: ['mult_factor_increase', 'mult_factor_decrease'],
    position_saturation: ['mult_factor_increase', 'mult_factor_decrease'],
    snake_saturation: ['mult_factor_increase', 'mult_factor_decrease'],
};

/** Deep-clone an effect and offset the leading FloatFunction(s) by `phase`. */
function applyPhaseToEffect(effect: Effect, phase: number): Effect {
    if (phase === 0) return effect;
    const result = JSON.parse(JSON.stringify(effect));
    for (const [key, fields] of Object.entries(PHASE_FIELDS)) {
        const sub = result[key];
        if (!sub) continue;
        for (const field of fields) {
            if (sub[field]) sub[field] = offsetFloatFunction(sub[field], phase);
        }
    }
    return result;
}

/** Per-element phase offset. Negative intensity reverses direction: offsets run
 *  from last element to first, so ring pairs (i, N+1-i) mirror each other. */
function perElementPhase(index: number, count: number, intensity: number): number {
    if (intensity >= 0) return index / count * intensity;
    return (count - 1 - index) / count * -intensity;
}

interface EffectWithElements {
    effect: Effect;
    elements: number[];
}

/**
 * A named part of the song, in beats (end exclusive). It can also fade in for fadeInBeats before startBeat and
 * fade out for fadeOutBeats after endBeat, overlapping the sections before and after it.
 */
export interface Section {
    name: string;
    startBeat: number;
    endBeat: number;
    fadeInBeats: number;
    fadeOutBeats: number;
}

/** A moment in the music to show on the player's timeline, e.g. a drum hit: its lane ("drum"), beat, and how
 *  strong it is (0-1). */
export interface Mark {
    lane: string;
    beat: number;
    strength: number;
}

export class Animation {

    private effects: EffectWithElements[] = [];

    /** The song's named sections, in the order they were declared with section(). */
    public sections: Section[] = [];

    /** Moments in the music shown on the player's timeline, declared with marks(). */
    public marks: Mark[] = [];

    /** Melody transcription shown alongside the sequence in the player. */
    public midiNotes: MidiNote[] = [];

    // Ring numbers that have a lilum pendant mirroring them. Each entry N makes
    // getSequence() emit a `lilum${N}` thing with an exact copy of ring N's
    // effects, so the pendant plays the same animation as that ring. Songs opt
    // in via mirrorToLilum(); see src/lilum/segments.ts for the matching
    // segment aliases that let position-based effects resolve on the pendant.
    private lilumRings: number[] = [];

    // How many times the rings play the animation: 0 loops it until the next
    // one starts (triggers). Songs play once (playOnce()), so the rings go dark
    // at the end instead of starting the song over while the audio runs on.
    private numRepeats = 0;

    constructor(
        public name: string,
        public bpm: number,
        public totalTimeSeconds: number,
        public startOffsetMs: number = 0,
        public beatTimestampsMs?: number[]
    ) { }

    /** Mirror the given ring number(s) onto same-named lilum pendant(s):
     *  ring N -> thing `lilum${N}`. No-op for songs that don't call it. */
    public mirrorToLilum(rings: number | number[]) {
        const list = Array.isArray(rings) ? rings : [rings];
        for (const r of list) if (!this.lilumRings.includes(r)) this.lilumRings.push(r);
    }

    /** Play the animation once: after totalTimeSeconds the rings stay dark. */
    public playOnce() {
        this.numRepeats = 1;
    }

    public sync(cb: Function) {
        const emptyEffectConfig: Partial<EffectConfig> = {
            segments: "all",
        };
        als.run({ animation: this, effectConfig: emptyEffectConfig }, cb);
    }

    public addEffect(effect: Effect | Function) {
        const store = als.getStore();
        if (typeof effect === "function") {
            for (let i = 0; i < store.elements.length; i++) {
                const phase = perElementPhase(i, store.elements.length, store.phase ?? 0);
                const e = effect(phase);
                this.effects.push({
                    effect: e,
                    elements: [store.elements[i]],
                });
            }
            return;
        }
        const phaseIntensity = store.phase ?? 0;
        if (phaseIntensity !== 0) {
            for (let i = 0; i < store.elements.length; i++) {
                const phase = perElementPhase(i, store.elements.length, phaseIntensity);
                this.effects.push({
                    effect: applyPhaseToEffect(effect, phase),
                    elements: [store.elements[i]],
                });
            }
            return;
        }
        this.effects.push({
            effect,
            elements: store.elements,
        });
    }

    /** Append ready-made effects (with their own effect_config) to one ring, after everything added so far.
     *  Used for Section Lab sections, which are built directly in the renderer's format. */
    public addRawEffects(ring: number, effects: Effect[]) {
        for (const effect of effects) this.effects.push({ effect, elements: [ring] });
    }

    public getSequence(): SequencePerThing {
        const seqPerThing: SequencePerThing = {};
        this.effects.forEach(effectWithElements => {
            effectWithElements.elements.forEach((element: number) => {
                const thingName = `ring${element}`;
                if (!seqPerThing[thingName]) {
                    seqPerThing[thingName] = {
                        effects: [],
                        duration_ms: this.totalTimeSeconds * 1000,
                        num_repeats: this.numRepeats,
                    };
                }
                seqPerThing[thingName].effects.push(effectWithElements.effect);
            });
        });
        // Mirror chosen rings onto their lilum pendants: lilum${N} gets an exact
        // copy of ring${N}'s sequence (same effects/segments). The pendant's
        // object defines the same segment names (lilum/segments.ts), so position
        // effects resolve over its 3-rings-of-9 geometry.
        for (const ring of this.lilumRings) {
            const source = seqPerThing[`ring${ring}`];
            if (!source) continue;
            seqPerThing[`lilum${ring}`] = JSON.parse(JSON.stringify(source));
        }
        return seqPerThing;
    }

}
