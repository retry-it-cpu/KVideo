'use client';

/**
 * LocaleProvider - Converts UI, movie titles, descriptions, and dynamically
 * streamed search results between Simplified and Traditional Chinese
 * using opencc-js + MutationObserver with lossless restoration.
 */

import { useEffect, useState } from 'react';
import { settingsStore, type LocaleOption } from '@/lib/store/settings-store';

const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'CODE', 'PRE', 'TEXTAREA']);
const CONVERTIBLE_ATTRS = ['placeholder', 'title', 'aria-label'] as const;

const originalTextMap = new WeakMap<Text, string>();
const originalAttrMap = new WeakMap<Element, Map<string, string>>();
const convertedTextNodes = new Set<Text>();
const convertedElements = new Set<Element>();

function shouldSkipElement(el: Element | null): boolean {
  let current: Element | null = el;
  while (current) {
    if (SKIP_TAGS.has(current.tagName) || current.classList.contains('ignore-opencc')) {
      return true;
    }
    if (current.tagName === 'INPUT') {
      const inputType = (current.getAttribute('type') || 'text').toLowerCase();
      if (inputType !== 'button' && inputType !== 'submit' && inputType !== 'reset') {
        // Still allow placeholder/title conversion on inputs, only skip text children
        return false;
      }
    }
    current = current.parentElement;
  }
  return false;
}

function convertNodeTree(root: Node, convert: (text: string) => string) {
  if (root.nodeType === Node.TEXT_NODE) {
    const textNode = root as Text;
    if (shouldSkipElement(textNode.parentElement)) return;
    const value = textNode.nodeValue;
    if (!value || !/[\u4e00-\u9fff]/.test(value)) return;

    const original = originalTextMap.has(textNode) ? originalTextMap.get(textNode)! : value;
    const converted = convert(original);
    if (converted !== value) {
      if (!originalTextMap.has(textNode)) {
        originalTextMap.set(textNode, original);
      }
      textNode.nodeValue = converted;
      convertedTextNodes.add(textNode);
    }
    return;
  }

  if (root.nodeType !== Node.ELEMENT_NODE && root.nodeType !== Node.DOCUMENT_NODE) {
    return;
  }

  if (root.nodeType === Node.ELEMENT_NODE) {
    const el = root as Element;
    if (SKIP_TAGS.has(el.tagName) || el.classList.contains('ignore-opencc')) {
      return;
    }

    for (const attr of CONVERTIBLE_ATTRS) {
      const attrVal = el.getAttribute(attr);
      if (!attrVal || !/[\u4e00-\u9fff]/.test(attrVal)) continue;

      let attrOriginals = originalAttrMap.get(el);
      const original = attrOriginals?.has(attr) ? attrOriginals.get(attr)! : attrVal;
      const converted = convert(original);
      if (converted !== attrVal) {
        if (!attrOriginals) {
          attrOriginals = new Map<string, string>();
          originalAttrMap.set(el, attrOriginals);
        }
        if (!attrOriginals.has(attr)) {
          attrOriginals.set(attr, original);
        }
        el.setAttribute(attr, converted);
        convertedElements.add(el);
      }
    }
  }

  const children = root.childNodes;
  for (let i = 0; i < children.length; i += 1) {
    convertNodeTree(children[i], convert);
  }
}

function restoreAllConvertedNodes() {
  convertedTextNodes.forEach((textNode) => {
    const original = originalTextMap.get(textNode);
    if (original !== undefined && textNode.isConnected) {
      textNode.nodeValue = original;
    }
  });
  convertedTextNodes.clear();

  convertedElements.forEach((el) => {
    const attrOriginals = originalAttrMap.get(el);
    if (attrOriginals && el.isConnected) {
      attrOriginals.forEach((original, attr) => {
        el.setAttribute(attr, original);
      });
    }
  });
  convertedElements.clear();
}

export function LocaleProvider() {
  const [locale, setLocale] = useState<LocaleOption>('zh-CN');

  // Listen for settings changes
  useEffect(() => {
    const settings = settingsStore.getSettings();
    setLocale(settings.locale);

    const unsub = settingsStore.subscribe(() => {
      const updated = settingsStore.getSettings();
      setLocale(updated.locale);
    });

    return unsub;
  }, []);

  // Apply DOM-level conversion + MutationObserver when locale is zh-TW
  useEffect(() => {
    if (locale !== 'zh-TW') {
      restoreAllConvertedNodes();
      document.documentElement.lang = 'zh-CN';
      return;
    }

    let cancelled = false;
    let observer: MutationObserver | null = null;
    let rafId: number | null = null;
    const pendingNodes = new Set<Node>();
    let originalDocumentTitle: string | null = null;

    (async () => {
      try {
        const OpenCC = await import('opencc-js');
        if (cancelled) return;

        const converter = OpenCC.Converter({ from: 'cn', to: 'twp' });
        document.documentElement.lang = 'zh-TW';

        if (document.title) {
          originalDocumentTitle = document.title;
          document.title = converter(document.title);
        }

        const flushPending = () => {
          rafId = null;
          if (cancelled) return;
          // Temporarily pause observer to prevent self-triggered loops
          observer?.disconnect();
          pendingNodes.forEach((node) => {
            if (node.isConnected) {
              convertNodeTree(node, converter);
            }
          });
          pendingNodes.clear();
          if (observer && document.body) {
            observer.observe(document.body, {
              childList: true,
              subtree: true,
              characterData: true,
            });
          }
        };

        const scheduleNode = (node: Node) => {
          pendingNodes.add(node);
          if (rafId === null) {
            rafId = window.requestAnimationFrame(flushPending);
          }
        };

        // Initial conversion of existing DOM
        if (document.body) {
          convertNodeTree(document.body, converter);
        }

        // Watch dynamic updates (streaming search results, modals, player metadata)
        observer = new MutationObserver((mutations) => {
          for (const mutation of mutations) {
            if (mutation.type === 'characterData') {
              // When React updates an existing text node directly, refresh stored original
              const textNode = mutation.target as Text;
              if (textNode.nodeValue !== null) {
                originalTextMap.set(textNode, textNode.nodeValue);
              }
              scheduleNode(textNode);
            } else if (mutation.type === 'childList') {
              mutation.addedNodes.forEach((added) => scheduleNode(added));
            }
          }
        });

        if (document.body) {
          observer.observe(document.body, {
            childList: true,
            subtree: true,
            characterData: true,
          });
        }
      } catch (err) {
        console.warn('[LocaleProvider] Failed to load opencc-js:', err);
      }
    })();

    return () => {
      cancelled = true;
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
      }
      observer?.disconnect();
      if (originalDocumentTitle !== null) {
        document.title = originalDocumentTitle;
      }
      restoreAllConvertedNodes();
      document.documentElement.lang = 'zh-CN';
    };
  }, [locale]);

  return null;
}
