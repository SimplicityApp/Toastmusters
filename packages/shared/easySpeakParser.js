import { BREAK_ROLE, DEFAULT_ROLE_RULES } from './timingRules.js';
import { roleFinder } from './simpleFormatParser.js';

/**
 * Whether a line holds a Pathways project reference, "( ... #1 ... )": an
 * opening bracket, later a "#" and a digit, later a closing bracket.
 *
 * What /\(.*#\d+.*\)/ tests, in one pass. That pattern backtracks cubically
 * on a long line of brackets and hashes (2 s for 18 KB), and since #111 the
 * Worker runs this parser on uploaded files.
 */
export function hasProjectRef(line) {
  const open = line.indexOf('(');
  if (open < 0) return false;
  const hash = line.slice(open + 1).search(/#\d/);
  if (hash < 0) return false;
  return line.indexOf(')', open + 1 + hash + 2) >= 0;
}

/**
 * Extracts the original short role name from EasySpeak role
 * Returns the matched short role name with proper capitalization, or null if not a short role
 */
function extractOriginalShortRole(easySpeakRole) {
  const normalized = easySpeakRole.toLowerCase().trim();

  const shortRoles = [
    'timer',
    'grammarian',
    'toast',
    'moment of humour',
    'moment of humor',
    'public speaking tip',
    'moment of reflection',
    'table topics master',
    'chairperson',
    'toastmaster',
    'sergeant at arms',
    'ah counter',
    'ah-counter',
  ];

  for (const shortRole of shortRoles) {
    if (normalized.includes(shortRole)) {
      // Try to extract the original casing from easySpeakRole
      const index = normalized.indexOf(shortRole);
      if (index !== -1) {
        const extracted = easySpeakRole.substring(index, index + shortRole.length);
        // Capitalize first letter of each word for better display ("Ah-Counter" has two)
        return extracted.split(' ').map(word =>
          word.split('-').map(part => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase()).join('-')
        ).join(' ');
      }
      // Fallback: capitalize the shortRole
      return shortRole.split(' ').map(word =>
        word.charAt(0).toUpperCase() + word.slice(1)
      ).join(' ');
    }
  }

  return null;
}

/**
 * Maps EasySpeak role names to app role names
 * Returns an object with { role, originalShortRole } where originalShortRole is only set for short roles
 */
function mapEasySpeakRoleToAppRole(easySpeakRole, speechDetails = null) {
  const normalized = easySpeakRole.toLowerCase().trim();

  // Speaker roles - check speech details for Ice Breaker
  if (normalized.includes('speaker')) {
    if (speechDetails) {
      const detailsLower = speechDetails.toLowerCase();
      if (detailsLower.includes('icebreaker') || detailsLower.includes('ice breaker')) {
        return { role: 'Ice Breaker' };
      }
    }
    return { role: 'Standard Speech' };
  }

  // Evaluator roles - check for General Evaluator first
  if (normalized.includes('general evaluator')) {
    return { role: 'General Evaluation' };
  }

  // Other evaluator roles (1st Evaluator, 2nd Evaluator, etc.)
  if (normalized.includes('evaluator')) {
    return { role: 'Speech Evaluation' };
  }

  // Short roles - various meeting roles
  const originalShortRole = extractOriginalShortRole(easySpeakRole);
  if (originalShortRole) {
    return { role: 'Short Roles', originalShortRole };
  }

  // Default fallback
  return { role: 'Standard Speech' };
}

/**
 * The role a row gets from the roles the user can pick, tried in this order:
 *  1. `named`, the role the agenda names: the one with the same words as the
 *     agenda's own wording, as findRoleByName reads them ("Ah Counter" is
 *     "ah-counter"; "1st Speaker" is not "Speaker");
 *  2. the built-in the row maps to above, while the user still has it;
 *  3. none. `role` is null and the row keeps the agenda's wording, for the
 *     Agenda tab to ask (#91). Timing it as some other role would be a guess.
 *
 * `roleText` is the role as the agenda words it. A row left with no role also
 * says when its speech is an Ice Breaker: that is all the agenda tells about
 * how long it runs.
 */
function listedRole(wording, mapped, roleNames, named) {
  if (named) return { role: named, originalShortRole: null, roleText: wording };
  if (roleNames.includes(mapped.role)) {
    return { role: mapped.role, originalShortRole: mapped.originalShortRole || null, roleText: wording };
  }
  return { role: null, originalShortRole: null, roleText: mapped.role === 'Ice Breaker' ? `${wording} - Ice Breaker` : wording };
}

/**
 * Checks if a role should be excluded from the agenda
 * Non-timing roles that don't need to be tracked
 */
function shouldExcludeRole(role) {
  if (!role) return false;

  const normalized = role.toLowerCase().trim();

  // Roles to exclude from agenda
  const excludedRoles = [
    'chairperson',
    'sergeant at arms',
    'timer',
    'table topics master',
    'toastmaster',
  ];

  // Check if role matches any excluded role (including numbered variants like "1st Sergeant at Arms")
  for (const excludedRole of excludedRoles) {
    if (normalized.includes(excludedRole)) {
      return true;
    }
  }

  return false;
}

/**
 * Detects if the text is in EasySpeak format
 */
export function isEasySpeakFormat(text) {
  const lines = text.split('\n');
  const textLower = text.toLowerCase();

  // Check for EasySpeak indicators
  return (
    textLower.includes('actual meeting roles') ||
    textLower.includes('role\tcl\tpresenter') ||
    /^\d+(st|nd|rd|th)\s+speaker/i.test(text) ||
    /^\d+(st|nd|rd|th)\s+evaluator/i.test(text) ||
    textLower.includes('general evaluator') ||
    textLower.includes('table topics master')
  );
}

// Two short roles the mapping above knows, as EasySpeak prints them: alone in
// the role cell or on a line, with or without a number. The whole text, not a
// word in it: "Public Speaking Tips for Beginners" is a speech title, and
// "Sarah Counter" is a person.
const AH_COUNTER_OR_TIP = /^(?:\d+(?:st|nd|rd|th)\s+)?(?:ah[\s-]counter|public\s+speaking\s+tip)$/i;

// The roles this parser knows by their words alone, each as the whole line,
// with or without a number in front: "Grammarian", "2nd Sergeant at Arms".
// Not a word in a line: "Tim Timer" is a person. A speaker or an evaluator is
// not here: it is read only with its number, and a line that starts with a
// number is never taken as a name.
const ROLE_ALONE = /^(?:\d+(?:st|nd|rd|th)\s+)?(?:general\s+evaluator|timer|grammarian|toast|toastmaster|table\s+topics\s+master|chairperson|sergeant\s+at\s+arms|moment\s+of\s+(?:humou?r|reflection)|ah[\s-]counter|public\s+speaking\s+tip)$/i;

/**
 * Checks if a line contains both role and name separated by tab or multiple spaces
 * Returns { role, name } if found, null otherwise
 *
 * `ownRole` finds the role the user added that a text names (roleFinder). A
 * row whose role cell names one is a role row too, though this parser has no
 * word for the role.
 */
function parseTabSeparatedRoleName(line, ownRole = () => null) {
  const trimmed = line.trim();
  if (!trimmed) return null;

  // Check for tab-separated: "Role\tName" or "Role\t\tName"
  const tabMatch = trimmed.match(/^(.+?)\t+(.+)$/);
  if (tabMatch) {
    const potentialRole = tabMatch[1].trim();
    const potentialName = tabMatch[2].trim();

    // Check if first part looks like a role
    const rolePatterns = [
      /^\d+(st|nd|rd|th)\s+speaker/i,
      /^\d+(st|nd|rd|th)\s+evaluator/i,
      /moment\s+of\s+(humou?r|reflection)/i,
      /timer|grammarian|toast|table\s+topics\s+master|chairperson|toastmaster|sergeant\s+at\s+arms|general\s+evaluator/i,
      AH_COUNTER_OR_TIP
    ];

    const looksLikeRole = rolePatterns.some(pattern => pattern.test(potentialRole)) ||
                          ownRole(potentialRole) !== null;

    // Check if second part looks like a name (not too long, doesn't contain role indicators)
    const looksLikeName = potentialName.length < 100 &&
                          !hasProjectRef(potentialName) &&
                          !potentialName.match(/\(\d+:\d+-\d+:\d+\s+min\)/i) &&
                          !potentialName.toLowerCase().includes('effective coaching') &&
                          !potentialName.toLowerCase().includes('dynamic leadership');

    if (looksLikeRole && looksLikeName) {
      return { role: potentialRole, name: potentialName };
    }
  }

  // Check for space-separated (2+ spaces): "Role    Name"
  const spaceMatch = trimmed.match(/^(.+?)\s{2,}(.+)$/);
  if (spaceMatch) {
    const potentialRole = spaceMatch[1].trim();
    const potentialName = spaceMatch[2].trim();

    // Check if first part looks like a role
    const rolePatterns = [
      /^\d+(st|nd|rd|th)\s+speaker/i,
      /^\d+(st|nd|rd|th)\s+evaluator/i,
      /moment\s+of\s+(humou?r|reflection)/i,
      /timer|grammarian|toast|table\s+topics\s+master|chairperson|toastmaster|sergeant\s+at\s+arms|general\s+evaluator/i,
      AH_COUNTER_OR_TIP
    ];

    const looksLikeRole = rolePatterns.some(pattern => pattern.test(potentialRole)) ||
                          ownRole(potentialRole) !== null;

    // Check if second part looks like a name
    const looksLikeName = potentialName.length < 100 &&
                          !hasProjectRef(potentialName) &&
                          !potentialName.match(/\(\d+:\d+-\d+:\d+\s+min\)/i) &&
                          !potentialName.toLowerCase().includes('effective coaching') &&
                          !potentialName.toLowerCase().includes('dynamic leadership');

    if (looksLikeRole && looksLikeName) {
      return { role: potentialRole, name: potentialName };
    }
  }

  return null;
}

/**
 * Parses EasySpeak meeting details format
 * Supports both "show speech details" and "hide speech details" modes
 *
 * `roleNames` are the roles the user can pick (the built-in ones when it is
 * left out). Each row comes back as `{name, role, roleText, originalShortRole,
 * speechDetails}`: `role` is one of `roleNames` or null (see listedRole),
 * `roleText` the role as the agenda words it. A row whose role this parser has
 * no word for ("Joke Master") is read when a role the user added has exactly
 * that name, and left out otherwise. The roles the timer skips stay out
 * whatever the user has.
 */
export function parseEasySpeakText(text, roleNames = Object.keys(DEFAULT_ROLE_RULES)) {
  const lines = text.split('\n');
  const items = [];
  let currentRole = null;
  let currentName = null;
  let speechDetails = null;
  let collectingSpeechDetails = false;
  let showSpeechDetailsMode = false;
  let skipPreviousEvaluators = false;

  const roles = Array.isArray(roleNames) ? roleNames : [];
  // The roles the user added. A built-in's name ("Ice Breaker", "Custom") is
  // the app's wording, never EasySpeak's, and can be the title of a speech.
  const ownRole = roleFinder(roles.filter((name) => !(name in DEFAULT_ROLE_RULES) && name !== BREAK_ROLE));
  const namedRole = roleFinder(roles);
  const roleRow = (line) => parseTabSeparatedRoleName(line, ownRole);

  // A line that is a role and nothing else: one this parser reads, or one of
  // the roles the user added. Never somebody's name.
  const isRoleLine = (line) => ROLE_ALONE.test(line) || ownRole(line) !== null;

  // Whether the line after `index` can be the name of the role on it. Not when
  // it is a role row of its own, or a role alone on its line: this role has
  // nobody in it yet, and the line below would be used up as its name.
  const nameFollows = (index) => {
    if (index + 1 >= lines.length) return false;
    const nextLine = lines[index + 1].trim();
    if (!nextLine || nextLine.match(/^\d+(st|nd|rd|th)\s+/i) || roleRow(nextLine) || isRoleLine(nextLine)) return false;
    return nextLine.length < 100 &&
           !nextLine.match(/^\d+\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/i) &&
           !nextLine.match(/^[a-z0-9]+\s+\d+\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/i) &&
           !hasProjectRef(nextLine) &&
           !nextLine.match(/\(\d+:\d+-\d+:\d+\s+min\)/i) &&
           !nextLine.toLowerCase().includes('deliver a speech') &&
           !nextLine.toLowerCase().includes('present either') &&
           !nextLine.toLowerCase().includes('effective coaching') &&
           !nextLine.toLowerCase().includes('dynamic leadership') &&
           !nextLine.toLowerCase().includes('pathways') &&
           !nextLine.toLowerCase().includes('previous evaluators');
  };

  // Puts the row in hand on the list, with the role it gets from `roles`.
  const pushItem = () => {
    items.push({
      name: currentName,
      ...listedRole(currentRole, mapEasySpeakRoleToAppRole(currentRole, speechDetails), roles, namedRole(currentRole)),
      speechDetails: showSpeechDetailsMode ? speechDetails : null
    });
  };

  // Detect if we're in "show speech details" mode
  // This mode has speech titles and project info after speaker names
  const textLower = text.toLowerCase();
  showSpeechDetailsMode = textLower.includes('effective coaching') ||
                         textLower.includes('dynamic leadership') ||
                         textLower.includes('pathways') ||
                         /\(\d+:\d+-\d+:\d+\s+min\)/.test(text);

  for (let i = 0; i < lines.length; i++) {
    const originalLine = lines[i];
    const line = originalLine.trim();
    const isIndented = originalLine.match(/^[\s\t]+/);

    // Skip empty lines
    if (!line) {
      // If we were collecting speech details, finalize the current item (only if not excluded)
      if (currentName && currentRole && collectingSpeechDetails && !shouldExcludeRole(currentRole)) {
        pushItem();
        currentName = null;
        currentRole = null;
        speechDetails = null;
        collectingSpeechDetails = false;
      }
      skipPreviousEvaluators = false;
      continue;
    }

    // Skip header lines
    if (line.toLowerCase().includes('actual meeting roles') ||
        line.toLowerCase().includes('role\tcl\tpresenter') ||
        line === 'Role' ||
        line === 'CL' ||
        line === 'Presenter' ||
        line.match(/^role\s+cl\s+presenter$/i)) {
      continue;
    }

    // First, check if this line contains both role and name (tab or space-separated)
    const tabSeparated = roleRow(originalLine);
    if (tabSeparated) {
      // Finalize previous item if exists (only if not excluded)
      if (currentName && currentRole && !shouldExcludeRole(currentRole)) {
        pushItem();
      }

      // Process the tab-separated role and name
      // If this role should be excluded, skip processing it
      if (shouldExcludeRole(tabSeparated.role)) {
        currentRole = null;
        currentName = null;
        speechDetails = null;
        collectingSpeechDetails = false;
        skipPreviousEvaluators = false;
        continue;
      }

      currentRole = tabSeparated.role;
      currentName = tabSeparated.name;
      speechDetails = null;
      collectingSpeechDetails = false;
      skipPreviousEvaluators = false;

      // Check if next line starts speech details (in show speech details mode).
      // A line that is itself a role row never is, however long: taken here,
      // "General Evaluator<TAB>Michael Lee" became the details of the row above
      // and the General Evaluator was never read.
      if (showSpeechDetailsMode && i + 1 < lines.length) {
        const nextLine = lines[i + 1].trim();
        const looksLikeSpeechDetails = nextLine &&
                                       !roleRow(nextLine) &&
                                       !nextLine.match(/^\d+(st|nd|rd|th)\s+/i) &&
                                       !nextLine.match(/^[a-z0-9]+\s+\d+\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/i) &&
                                       (hasProjectRef(nextLine) ||
                                        nextLine.match(/\(\d+:\d+-\d+:\d+\s+min\)/i) ||
                                        nextLine.toLowerCase().includes('effective coaching') ||
                                        nextLine.toLowerCase().includes('dynamic leadership') ||
                                        nextLine.toLowerCase().includes('pathways') ||
                                        nextLine.length > 20);

        if (looksLikeSpeechDetails) {
          collectingSpeechDetails = true;
          speechDetails = nextLine;
          i++; // Skip next line since we're processing it
        }
      }
      continue;
    }

    // Check if this line is a role header
    // Allow role detection even on indented lines (from table copies)
    const trimmedLine = line.trim();
    const isRoleHeader = (
      /^\d+(st|nd|rd|th)\s+speaker/i.test(trimmedLine) ||
      /^\d+(st|nd|rd|th)\s+evaluator/i.test(trimmedLine) ||
      trimmedLine.toLowerCase().includes('general evaluator') ||
      trimmedLine.toLowerCase().includes('timer') ||
      trimmedLine.toLowerCase().includes('grammarian') ||
      trimmedLine.toLowerCase().includes('toast') ||
      // "humor" as a word of its own: "humorous" is in many a speech title, and "humour" never was in it.
      (trimmedLine.toLowerCase().includes('moment') && (trimmedLine.toLowerCase().includes('humour') || /\bhumor\b/i.test(trimmedLine) || trimmedLine.toLowerCase().includes('reflection'))) ||
      trimmedLine.toLowerCase().includes('table topics master') ||
      trimmedLine.toLowerCase().includes('chairperson') ||
      trimmedLine.toLowerCase().includes('toastmaster') ||
      (trimmedLine.toLowerCase().includes('sergeant') && trimmedLine.toLowerCase().includes('arms')) ||
      AH_COUNTER_OR_TIP.test(trimmedLine) ||
      // One of the roles the user added, alone on its line with a name under it.
      (ownRole(trimmedLine) !== null && nameFollows(i))
    );

    if (isRoleHeader) {
      // Finalize previous item if exists (only if not excluded)
      if (currentName && currentRole && !shouldExcludeRole(currentRole)) {
        pushItem();
      }

      // Start new role (use trimmed line to remove indentation)
      // If this role should be excluded, skip processing it
      if (shouldExcludeRole(trimmedLine)) {
        currentRole = null;
        currentName = null;
        speechDetails = null;
        collectingSpeechDetails = false;
        skipPreviousEvaluators = false;
        continue;
      }

      currentRole = trimmedLine;
      currentName = null;
      speechDetails = null;
      collectingSpeechDetails = false;
      skipPreviousEvaluators = false;

      // Check if next line contains a name (even if not indented)
      if (nameFollows(i)) {
        currentName = lines[i + 1].trim();
        i++; // Skip next line since we're processing it
      }

      continue;
    }

    // Skip "Previous Evaluators" section
    if (line.toLowerCase().includes('previous evaluators')) {
      skipPreviousEvaluators = true;
      continue;
    }

    // Skip lines in "Previous Evaluators" section (username + date format)
    if (skipPreviousEvaluators) {
      if (line.match(/^[a-z0-9]+\s+\d+\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/i) ||
          line.match(/^\d+\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/i)) {
        continue;
      } else {
        // End of previous evaluators section
        skipPreviousEvaluators = false;
      }
    }

    // If we're collecting speech details, continue collecting
    // Note: Role headers are handled earlier, so if we hit one, currentName will be null
    if (collectingSpeechDetails && currentName && currentRole) {
      // Stop collecting if we hit what looks like a new name (indented line that looks like a name)
      // This handles the case where multiple speakers have the same role
      if (isIndented && line.length < 100 &&
          !hasProjectRef(line) &&
          !line.match(/\(\d+:\d+-\d+:\d+\s+min\)/i) &&
          !line.toLowerCase().includes('effective coaching') &&
          !line.toLowerCase().includes('dynamic leadership') &&
          !line.toLowerCase().includes('pathways') &&
          !line.toLowerCase().includes('deliver') &&
          !line.toLowerCase().includes('present') &&
          !line.match(/^\d+\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/i) &&
          !line.match(/^[a-z0-9]+\s+\d+\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/i)) {
        // This might be a new name, finalize current item (only if not excluded)
        if (!shouldExcludeRole(currentRole)) {
          pushItem();
        }
        currentName = null;
        currentRole = null;
        speechDetails = null;
        collectingSpeechDetails = false;
        // Continue to process this line as potential name (will be handled in name check below)
        continue;
      }

      // Continue collecting speech details
      if (line &&
          !line.match(/^[a-z0-9]+\s+\d+\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/i)) { // Not username + date
        speechDetails = (speechDetails ? speechDetails + ' ' : '') + line;
      }
      continue;
    }

    // Check if this line contains a name
    // Allow both indented and non-indented lines when we have a currentRole
    // This handles cases where table copy splits role and name into separate lines
    if (currentRole && !currentName && !skipPreviousEvaluators) {
      const name = line.trim();

      // A role alone on its line that was not read as a role above: one of the
      // user's, with no name under it. It is not the name of the role in hand,
      // and that role has nobody in it: a name further down is not put on it
      // by a guess.
      if (isRoleLine(name)) {
        currentRole = null;
        continue;
      }

      // Check if it looks like a name (not a date, not a project path, not instructions, not a role)
      const isName = name &&
                     !name.match(/^\d+(st|nd|rd|th)\s+/i) && // Not a role header
                     !name.match(/^\d+\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/i) && // Not a date
                     !name.match(/^[a-z0-9]+\s+\d+\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/i) && // Not username + date
                     !hasProjectRef(name) && // Not project path
                     !name.match(/\(\d+:\d+-\d+:\d+\s+min\)/i) && // Not time range
                     !name.toLowerCase().includes('deliver a speech') &&
                     !name.toLowerCase().includes('present either') &&
                     !name.toLowerCase().includes('effective coaching') &&
                     !name.toLowerCase().includes('dynamic leadership') &&
                     !name.toLowerCase().includes('pathways') &&
                     !name.toLowerCase().includes('previous evaluators') &&
                     name.length < 100 && // Reasonable name length
                     name.length > 0; // Not empty

      if (isName) {
        currentName = name;
        collectingSpeechDetails = false;
        speechDetails = null;
        continue; // Process name, next iteration will check for speech details
      }
    }

    // Check if current line is speech details (after a name, in show speech details mode)
    // Speech details can be indented or not, but should follow a name
    if (currentName && currentRole && !collectingSpeechDetails && showSpeechDetailsMode) {
      const looksLikeSpeechDetails = line &&
                                     !line.match(/^\d+(st|nd|rd|th)\s+/i) && // Not a role header
                                     !line.match(/^[a-z0-9]+\s+\d+\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/i) && // Not username + date
                                     !isRoleHeader && // Not a role header
                                     (hasProjectRef(line) || // Contains project path
                                      line.match(/\(\d+:\d+-\d+:\d+\s+min\)/i) || // Contains time range
                                      line.toLowerCase().includes('effective coaching') ||
                                      line.toLowerCase().includes('dynamic leadership') ||
                                      line.toLowerCase().includes('pathways') ||
                                      (line.length > 15 && // Reasonable length for speech title
                                       !line.toLowerCase().includes('deliver a speech') &&
                                       !line.toLowerCase().includes('present either') &&
                                       !line.toLowerCase().includes('previous evaluators')));

      if (looksLikeSpeechDetails) {
        collectingSpeechDetails = true;
        speechDetails = line;
        continue;
      }
    }
  }

  // Finalize last item if exists (only if not excluded)
  if (currentName && currentRole && !shouldExcludeRole(currentRole)) {
    pushItem();
  }

  return items;
}
