const { GAME_CONSTANTS } = require('../constants');

const normalizeAnswer = (value) => String(value ?? '')
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '')
  .toLocaleLowerCase('es')
  .replace(/[^\p{L}\p{N}]+/gu, ' ')
  .trim()
  .replace(/\s+/g, ' ');

const evaluateRiddleAnswer = (answer, acceptedAnswers) => {
  if (!Array.isArray(acceptedAnswers) || acceptedAnswers.length === 0) return false;
  const withoutArticle = (value) => value.replace(/^(?:el|la|los|las|un|una|unos|unas)\s+/, '');
  const normalizedAnswer = withoutArticle(normalizeAnswer(answer));
  if (!normalizedAnswer) return false;
  return acceptedAnswers.some((accepted) => withoutArticle(normalizeAnswer(accepted)) === normalizedAnswer);
};

const hasRiddleOptions = (options, answers) => {
  if (!Array.isArray(options) || options.length < 2 || options.length > 8 ||
      options.some(option => typeof option !== 'string' || !normalizeAnswer(option))) return false;
  const normalized = options.map(normalizeAnswer);
  return new Set(normalized).size === options.length &&
    options.filter(option => evaluateRiddleAnswer(option, answers)).length === 1;
};

const getChallengePoints = (type, outcome = {}) => {
  if (outcome.cancelled || outcome.expired || !outcome.success) return 0;
  if (Number.isInteger(outcome.configuredPoints) && outcome.configuredPoints >= 0) return outcome.configuredPoints;
  if (type === GAME_CONSTANTS.CHALLENGE_TYPES.TRIVIA) return GAME_CONSTANTS.POINTS.TRIVIA_CORRECT;
  if (type === GAME_CONSTANTS.CHALLENGE_TYPES.RIDDLE) return GAME_CONSTANTS.POINTS.RIDDLE_CORRECT;
  if (type === GAME_CONSTANTS.CHALLENGE_TYPES.KARAOKE) return GAME_CONSTANTS.POINTS.KARAOKE_COMPLETED;
  return GAME_CONSTANTS.POINTS.CHALLENGE_COMPLETED;
};

module.exports = { normalizeAnswer, evaluateRiddleAnswer, hasRiddleOptions, getChallengePoints };
