import { ProviderFailure, registerLimits, releaseLimits, BudgetExceeded } from './game-limits.js';
/**
 * Generic Game Runner
 * Orchestrates any turn-based game with LLM players.
 * Each game plugin exports phases, and the runner executes them in sequence.
 */

import { getTokenUsage, clearTokenUsage } from './llm-client.js';
import { clearGameSessions, getGameSessions } from './session-manager.js';

// Game control: pause/resume/stop
const gameControls = new Map();

export function pauseGame(gameId) {
  const ctrl = gameControls.get(gameId);
  if (!ctrl || ctrl.stopped || ctrl.paused) return;
  ctrl.paused = true;
  ctrl.pauseController.abort();
  ctrl.broadcast('game_paused');
}

export function resumeGame(gameId) {
  const ctrl = gameControls.get(gameId);
  if (ctrl && ctrl.paused && !ctrl.stopped) {
    ctrl.pauseController = new AbortController();
    ctrl.paused = false;
    ctrl.broadcast('game_resumed');
    if (ctrl.resumeResolve) { ctrl.resumeResolve(); ctrl.resumeResolve = null; ctrl.resumePromise = null; }
  }
}

export function stopGame(gameId) {
  const ctrl = gameControls.get(gameId);
  if (ctrl) {
    if (ctrl.stopped) return;
    ctrl.stopped = true;
    ctrl.controller.abort(new Error('GAME_STOPPED'));
    ctrl.onStop?.();
    ctrl.paused = false;
    if (ctrl.resumeResolve) { ctrl.resumeResolve(); ctrl.resumeResolve = null; ctrl.resumePromise = null; }
  }
}

export function getGameControl(gameId) {
  return gameControls.get(gameId);
}

export function listRunningGames() {
  return [...gameControls.entries()]
    .filter(([, c]) => !c.stopped)
    .map(([id, c]) => ({ id, paused: c.paused }));
}

export async function runGame(gamePlugin, options = {}) {
  const onEvent = options.onEvent || (() => {});

  // Let the plugin create and setup the game
  const game = gamePlugin.setup(options);

  const control = {
    paused: false, stopped: false, resumeResolve: null,
    pauseController: new AbortController(),
    broadcast: type => onEvent({ type, round:game.round }),
    controller: new AbortController(), onStop: options.onStop,
  };
  control.failures = new Map();
  control.waitForResume = async () => {
    while (control.paused && !control.stopped) {
      control.resumePromise ??= new Promise(resolve => { control.resumeResolve = resolve; });
      await control.resumePromise;
    }
  };
  game.signal = control.controller.signal;
  gameControls.set(game.id, control);
  const budget = options.tokenBudget ?? gamePlugin.defaultTokenBudget?.(game.players.length) ?? 500000;
  let warned = false;
  control.account = (used, estimated) => {
    const prefix = estimated ? '按当前估算，' : ''
    if (used >= budget) {
      const event = { type:'budget_exceeded', round:game.round, used, budget, estimated,
        message:prefix+`本局已用 ${used} Token，达到 ${budget} Token 的预算上限，对局结束。` };
      game.log.push(event);
      onEvent(event);
      throw new BudgetExceeded();
    }
    if (!warned && used >= budget * 0.8) {
      warned = true;
      const message = prefix+`本局已用 ${used} / ${budget} Token，达到预算的 80%。`;
      const event = { type:'budget_warning', round:game.round, used, budget, estimated, message };
      game.log.push(event);
      onEvent(event);
    }
  };
  control.onProviderFailure = detail => {
    if (game.hideProviderMessages) delete detail.providerMessage
    const event = { type:'provider_attempt_error', round:game.round, time:new Date().toISOString(), ...detail };
    game.log.push(event);
    onEvent(event);
  };
  registerLimits(game.id, control);
  try {
    // Tag game with type for DB
    game.gameType = gamePlugin.id;

    // Pass game reference to server for DB saves
    const onGameRef = options.onGameRef || (() => {});
    onGameRef(game);

    onEvent({
      ...game.publicStart,
      type: 'game_start', tokenBudget: budget,
      gameId: game.id,
      gameType: gamePlugin.id,
      players: game.privateSessions
        ? game.players.map(({name,model,alive})=>({name,model,alive}))
        : game.players.map(p => ({ name: p.name, alive: p.alive, role: p.role, party: p.party, team: p.team, model: p.model, word: p.word })),
    });

    // Safety limit: count actual game rounds, not phase iterations
    const maxRounds = Math.min(options.maxRounds || 15, 15);
    let iterations = 0;
    const maxIterations = maxRounds * 6; // ~6 phases per round max

    while (!gamePlugin.isOver(game) && game.round <= maxRounds && iterations++ < maxIterations) {
      // Check stop
      if (control.stopped) {
        gamePlugin.forceEnd(game, 'stopped_by_user');
        break;
      }

      // Check pause: wait until resumed
      if (control.paused) {
        await control.waitForResume();
        if (control.stopped) { gamePlugin.forceEnd(game, 'stopped_by_user'); break; }
      }

      try {
        const phase = gamePlugin.getCurrentPhase(game);
        if (!phase) break;

        await phase.execute(game, {
          onEvent: (event) => {
            const tokens = getTokenUsage(game.id);
            onEvent({
              ...event,
              round: game.round,
              tokensInput: tokens.input,
              tokensOutput: tokens.output,
              tokensCacheRead: tokens.cacheRead || 0,
              tokensCacheWrite: tokens.cacheWrite || 0,
              tokensTotalSent: tokens.totalSent || 0,
              apiCalls: tokens.calls,
            });
          },
          // Allow phases to check pause/stop between sequential calls
          async checkPause() {
            if (control.stopped) throw new Error('GAME_STOPPED');
            if (control.paused) {
              await control.waitForResume();
              if (control.stopped) throw new Error('GAME_STOPPED');
            }
          },
        });
      } catch (err) {
        if (err instanceof ProviderFailure) {
          const event = {
            type: 'provider_error', round: game.round, provider: err.provider,
            ...err.providerDetail, model: err.model, status: err.status, message: err.message,
          };
          game.providerError = event;
          game.log.push(event);
          onEvent(event);
          gamePlugin.forceEnd(game, 'provider_error');
          game.errorStatus = true;
          break;
        }
        if (err instanceof BudgetExceeded) {
          gamePlugin.forceEnd(game, 'token_budget');
          break;
        }
        if (control.stopped || err.message === 'GAME_STOPPED') {
          gamePlugin.forceEnd(game, 'stopped_by_user');
          break;
        }

        console.error(`Error in round ${game.round}:`, err.message, err.stack);
        game.log.push({ type: 'error', round: game.round, message: err.message });
        onEvent({ type: 'error', round: game.round, message: err.message });

        // Unexpected plugin error outside a handled decision.
        gamePlugin.forceEnd(game, 'llm_error');
        game.errorStatus = true;
        break;
      }
    }

    // Finalize
    if (!gamePlugin.isOver(game)) {
      gamePlugin.forceEnd(game, 'max_rounds');
    }

    if (game.winReason === 'max_rounds' && game.round > maxRounds) game.round = maxRounds;
    game.tokenUsage = getTokenUsage(game.id);
    const sessions = getGameSessions(game.id);
    game.sessions = game.privateSessions ? {} : sessions;
    // Persist the bounded session window, summary, and cumulative token totals.
    game.sessionStats = {};
    for (const [key, session] of Object.entries(sessions)) {
      if (game.privateSessions) {
        // Attribute usage without persisting prompts, identities or ballot-specific keys.
        const seat = key.match(/^(?:player|sealed):([0-9]+)(?::|$)/)?.[1];
        if (seat===undefined) continue;
        const row = game.sessionStats['player:'+seat+':usage'] ??= {tokens:{}};
        for (const [field,total] of Object.entries(session.tokens)) {
          row.tokens[field] = (row.tokens[field] || 0)+total;
        }
        continue;
      }
      game.sessionStats[key] = {
        systemPrompt: session.systemPrompt,
        messages: session.messages,
        summary: session.summary,
        tokens: session.tokens,
        messageCount: session.messageCount,
      };
    }

    onEvent({
      type: 'game_end',
      ...(game.privateSessions ? {players:game.players.map(({name,model,role,party})=>({name,model,role,party}))} : {}),
      estimated: !!game.tokenUsage.estimated,
      tokensUsed: (game.tokenUsage.totalSent || game.tokenUsage.input) + game.tokenUsage.output,
      tokenBudget: budget,
      winner: game.winner,
      reason: game.winReason,
      round: game.round,
    });

    return game;
  } finally {
    control.controller.abort();
    control.failures.clear();
    releaseLimits(game.id);
    clearGameSessions(game.id);
    clearTokenUsage(game.id);
    gameControls.delete(game.id);
  }
}
