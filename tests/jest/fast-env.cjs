"use strict";

/**
 * Drop-in React Native / Node Jest environment using `vm.constants.DONT_CONTEXTIFY` (Node 22.8+).
 *
 * Jest 29's built-in `jest-environment-node` calls `vm.createContext()` with a contextified proxy
 * global, which on Node 24 triggers a C++ interceptor on every global builtin access (`Math`,
 * `Date`, `Object`, `Map`, `Set`, etc.) and slows JS execution by 30–60x. Passing
 * `vm.constants.DONT_CONTEXTIFY` gives each test file its own isolated V8 realm with direct
 * TurboFan inline caches—matching Jest 30's behavior while preserving full per-file isolation.
 */
const vm = require("node:vm");
const { LegacyFakeTimers, ModernFakeTimers } = require("@jest/fake-timers");
const { ModuleMocker } = require("jest-mock");
const { installCommonGlobals } = require("jest-util");

const DENY_LIST = new Set([
  "GLOBAL",
  "root",
  "global",
  "globalThis",
  "Buffer",
  "ArrayBuffer",
  "Uint8Array",
  "jest-symbol-do-not-touch",
]);

const NODE_GLOBALS = new Map(
  Object.getOwnPropertyNames(globalThis)
    .filter((name) => !DENY_LIST.has(name))
    .map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)])
    .filter(([, descriptor]) => Boolean(descriptor)),
);

const DONT_CONTEXTIFY = vm.constants && vm.constants.DONT_CONTEXTIFY;

class FastNodeEnvironment {
  customExportConditions = ["node", "node-addons"];

  constructor(config, context) {
    const { projectConfig } = config;
    this.context = DONT_CONTEXTIFY ? vm.createContext(DONT_CONTEXTIFY) : vm.createContext();
    const global = vm.runInContext("this", Object.assign(this.context, projectConfig.testEnvironmentOptions));
    this.global = global;
    global.__HAFIZ_IS_TSX_TEST__ = Boolean(context && typeof context.testPath === "string" && context.testPath.endsWith(".tsx"));

    const contextGlobals = new Set(Object.getOwnPropertyNames(global));
    for (const [key, descriptor] of NODE_GLOBALS) {
      if (contextGlobals.has(key)) continue;
      if (descriptor.configurable) {
        Object.defineProperty(global, key, {
          configurable: true,
          enumerable: descriptor.enumerable,
          get() {
            const value = globalThis[key];
            Object.defineProperty(global, key, {
              configurable: true,
              enumerable: descriptor.enumerable,
              value,
              writable: true,
            });
            return value;
          },
          set(value) {
            Object.defineProperty(global, key, {
              configurable: true,
              enumerable: descriptor.enumerable,
              value,
              writable: true,
            });
          },
        });
      } else if ("value" in descriptor) {
        Object.defineProperty(global, key, {
          configurable: false,
          enumerable: descriptor.enumerable,
          value: descriptor.value,
          writable: descriptor.writable,
        });
      } else {
        Object.defineProperty(global, key, {
          configurable: false,
          enumerable: descriptor.enumerable,
          get: descriptor.get,
          set: descriptor.set,
        });
      }
    }

    global.global = global;
    global.Buffer = globalThis.Buffer;
    global.ArrayBuffer = ArrayBuffer;
    global.Uint8Array = Uint8Array;
    installCommonGlobals(global, projectConfig.globals);
    global.Error.stackTraceLimit = 100;

    if ("customExportConditions" in projectConfig.testEnvironmentOptions) {
      const { customExportConditions } = projectConfig.testEnvironmentOptions;
      if (Array.isArray(customExportConditions) && customExportConditions.every((v) => typeof v === "string")) {
        this._configuredExportConditions = customExportConditions;
      } else {
        throw new Error("Custom export conditions specified but they are not an array of strings");
      }
    }

    this.moduleMocker = new ModuleMocker(global);
    this.fakeTimers = new LegacyFakeTimers({
      config: projectConfig,
      global,
      moduleMocker: this.moduleMocker,
      timerConfig: {
        idToRef: (id) => ({
          id,
          ref() {
            return this;
          },
          unref() {
            return this;
          },
        }),
        refToId: (timer) => timer?.id,
      },
    });
    this.fakeTimersModern = new ModernFakeTimers({
      config: projectConfig,
      global,
    });
  }

  async setup() {}

  async teardown() {
    if (this.fakeTimers) this.fakeTimers.dispose();
    if (this.fakeTimersModern) this.fakeTimersModern.dispose();
    this.context = null;
    this.global = null;
    this.moduleMocker = null;
    this.fakeTimers = null;
    this.fakeTimersModern = null;
  }

  exportConditions() {
    return this._configuredExportConditions ?? this.customExportConditions;
  }

  getVmContext() {
    return this.context;
  }
}

class FastReactNativeEnvironment extends FastNodeEnvironment {
  customExportConditions = ["require", "react-native"];
}

module.exports = FastReactNativeEnvironment;
module.exports.FastNodeEnvironment = FastNodeEnvironment;
module.exports.FastReactNativeEnvironment = FastReactNativeEnvironment;
