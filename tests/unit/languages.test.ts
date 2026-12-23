import { describe, expect, it } from 'vitest';
import {
  canonicalLanguages,
  detectLanguageFromScript,
  languageLabel,
  normalizeLanguage,
  sharedLanguages,
} from '@/lib/constants/languages';

describe('language codes', () => {
  it('maps labels and aliases onto codes, keeping order, dropping unknowns and duplicates', () => {
    expect(canonicalLanguages(['Arabic', 'ar', 'Tagalog', 'Malayalam', 'junk'])).toEqual(['ar', 'fil', 'ml']);
  });

  it('caps at three, the first being the primary language', () => {
    expect(canonicalLanguages(['en', 'ar', 'hi', 'ur'])).toEqual(['en', 'ar', 'hi']);
  });

  it('treats a label and its code as the same language when comparing people', () => {
    expect(sharedLanguages(['Arabic', 'English'], ['ar', 'fr'])).toEqual(['ar']);
    expect(sharedLanguages(['en'], ['ar'])).toEqual([]);
  });

  it('understands legacy labels and rejects unknown ones', () => {
    expect(normalizeLanguage('Persian')).toBe('fa');
    expect(normalizeLanguage('Klingon')).toBeNull();
    expect(languageLabel('ml')).toBe('Malayalam');
  });
});

describe('detecting a language from script', () => {
  it.each([
    ['مرحبا كيف حالك', 'ar'],
    ['привет', 'ru'],
    ['മലയാളം', 'ml'],
    ['नमस्ते', 'hi'],
    ['ہے ٹھیک', 'ur'],
  ])('%s -> %s', (text, code) => {
    expect(detectLanguageFromScript(text)).toBe(code);
  });

  it('says nothing for Latin text, and for Arabic script that could be Persian', () => {
    expect(detectLanguageFromScript('hello')).toBeNull();
    expect(detectLanguageFromScript('پارسی چ')).toBeNull();
  });
});
