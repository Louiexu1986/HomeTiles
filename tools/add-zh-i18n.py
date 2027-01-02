#!/usr/bin/env python3
# -*- coding: utf-8 -*-
# Inserts the zh-CN language into src/core/i18n/i18n.cpp.
# Reads tools/zh_translations.py (ZH list + LOCALE dict), verifies counts
# against kStringsEn/kLocaleEn, generates kStringsZh/kLocaleZh, inserts them
# and registers the language in kLanguages[].
import re
import sys

sys.path.insert(0, __import__('os').path.dirname(__file__))
from zh_translations import ZH, LOCALE  # noqa: E402

PATH = 'src/core/i18n/i18n.cpp'
src = open(PATH, encoding='utf-8').read()

# --- Extract English kStringsEn string literals (positional) ---
def extract_strings_block(name):
    m = re.search(r'static const Strings ' + name + r' = \{(.*?)\n\};', src, re.S)
    assert m, name + ' not found'
    body = m.group(1)
    # match C string literals that are positional values
    vals = re.findall(r'"((?:[^"\\]|\\.)*)"', body)
    return vals

en = extract_strings_block('kStringsEn')
print('English kStringsEn count:', len(en))
print('Chinese ZH count:', len(ZH))
assert len(ZH) == len(en), 'ZH count mismatch'
assert len(ZH) == 845, 'expected 845'

# --- Verify format specifiers are preserved (rough check) ---
def specs(s):
    return re.findall(r'%[sdulfegx]', s)
bad = 0
for i, (e, z) in enumerate(zip(en, ZH)):
    if sorted(specs(e)) != sorted(specs(z)):
        print('SPEC MISMATCH @%d: en=%r zh=%r' % (i, e, z))
        bad += 1
print('spec mismatches:', bad)

# --- Generate kStringsZh ---
def cstr(s):
    return '"' + s.replace('\\', '\\\\').replace('"', '\\"').replace('\n', '\\n').replace('\t', '\\t') + '"'

zh_lines = ['static const Strings kStringsZh = {']
for z in ZH:
    zh_lines.append('    ' + cstr(z) + ',')
zh_lines.append('};')
kstrings_zh = '\n'.join(zh_lines)

# --- Generate kLocaleZh ---
def arr(items):
    return '{' + ', '.join(cstr(x) for x in items) + '}'

def arr_3_3(items):
    # Six-entry array split 3 + 3 across two lines, matching the upstream
    # formatting that test-weather-sensor-overrides.mjs asserts for
    # weather_tile_labels.
    assert len(items) == 6, 'arr_3_3 expects 6 items'
    first = ', '.join(cstr(x) for x in items[:3])
    second = ', '.join(cstr(x) for x in items[3:])
    return '{' + first + ',\n     ' + second + '}'

def u8(v, comment):
    return '%d,  // %s' % (v, comment)

L = ['static const LocaleProfile kLocaleZh = {']
L.append('    ' + cstr(LOCALE['code']) + ',')
L.append('    ' + cstr(LOCALE['native_name']) + ',')
L.append('    ' + cstr(LOCALE['decimal_separator']) + ',')
L.append('    ' + cstr(LOCALE['weather_today']) + ',')
L.append('    ' + cstr(LOCALE['weather_tomorrow']) + ',')
L.append('    ' + cstr(LOCALE['weather_today_button']) + ',')
L.append('    ' + arr(LOCALE['weather_weekdays_short']) + ',')
L.append('    ' + arr(LOCALE['weather_months_short']) + ',')
L.append('    ' + arr(LOCALE['weather_conditions']) + ',')
L.append('    ' + arr_3_3(LOCALE['weather_tile_labels']) + ',')
L.append('    ' + cstr(LOCALE['tile_type_climate']) + ',')
L.append('    ' + cstr(LOCALE['climate_entity']) + ',')
L.append('    ' + cstr(LOCALE['climate_target_temperature']) + ',')
L.append('    ' + cstr(LOCALE['climate_target_humidity']) + ',')
L.append('    ' + cstr(LOCALE['climate_humidity_caption']) + ',')
L.append('    ' + cstr(LOCALE['climate_heating_target']) + ',')
L.append('    ' + cstr(LOCALE['climate_cooling_target']) + ',')
L.append('    ' + arr(LOCALE['climate_states']) + ',')
L.append('    ' + arr(LOCALE['climate_value_labels']) + ',')
L.append('    ' + arr(LOCALE['climate_control_labels']) + ',')
L.append('    ' + arr(LOCALE['climate_option_labels']) + ',')
L.append('    ' + arr(LOCALE['climate_mini_labels']) + ',')
L.append('    ' + arr(LOCALE['cover_labels']) + ',')
L.append('    ' + arr(LOCALE['cover_states']) + ',')
L.append('    ' + u8(LOCALE['default_time_format'], '24-hour'))
L.append('    ' + u8(LOCALE['default_date_format'], 'year/month/day'))
L.append('    ' + cstr(LOCALE['hour_axis_suffix']) + ',')
L.append('    ' + cstr(LOCALE['short_date_pattern']) + ',')
L.append('    ' + arr(LOCALE['weekday_names']) + ',')
L.append('    ' + arr(LOCALE['timezone_group_labels']) + ',')
L.append('    ' + arr(LOCALE['timezone_labels']) + ',')
L.append('    ' + arr(LOCALE['binary_sensor_labels']) + ',')
L.append('    ' + arr(LOCALE['binary_sensor_states']) + ',')
L.append('    ' + arr(LOCALE['editable_labels']) + ',')
L.append('    ' + arr(LOCALE['device_labels']) + ',')
L.append('    ' + arr(LOCALE['lock_states']) + ',')
L.append('    ' + arr(LOCALE['alarm_states']) + ',')
L.append('    ' + arr(LOCALE['calendar_labels']) + ',')
L.append('    ' + arr(LOCALE['month_names']) + ',')
L.append('    ' + u8(LOCALE['first_weekday'], 'Monday'))
L.append('    ' + arr(LOCALE['vacuum_labels']) + ',')
L.append('    ' + arr(LOCALE['vacuum_states']) + ',')
L.append('    ' + arr(LOCALE['power_flow_labels']) + ',')
L.append('    ' + arr(LOCALE['entity_picker_labels']) + ',')
L.append('    ' + arr(LOCALE['entity_kind_labels']) + ',')
L.append('    ' + arr(LOCALE['icon_picker_labels']) + ',')
L.append('    ' + arr(LOCALE['month_names_in_date']) + ',')
L.append('    ' + cstr(LOCALE['long_date_pattern']) + ',')
L.append('    ' + cstr(LOCALE['long_date_year_pattern']) + ',')
L.append('    ' + u8(LOCALE['keyboard_layout'], 'QWERTY'))
L.append('    ' + cstr(LOCALE['keyboard_letters']) + ',')
L.append('    ' + arr(LOCALE['energy_period_labels']))
L.append('};')
klocale_zh = '\n'.join(L)

# --- Insert both blocks after kLocaleEn (before kLocaleFr) ---
anchor = 'static const LocaleProfile kLocaleFr = {'
assert anchor in src
block = kstrings_zh + '\n\n' + klocale_zh + '\n\n'
src = src.replace(anchor, block + anchor, 1)

# --- Register in kLanguages[] ---
reg_anchor = '    {&kStringsRu, &kLocaleRu},\n};'
assert reg_anchor in src
src = src.replace(reg_anchor, '    {&kStringsRu, &kLocaleRu},\n    {&kStringsZh, &kLocaleZh},\n};', 1)

open(PATH, 'w', encoding='utf-8').write(src)
print('Inserted kStringsZh + kLocaleZh and registered zh in kLanguages[]')

# --- Verify array sizes against the struct ---
def arr_len(name, expected):
    a = LOCALE[name]
    assert len(a) == expected, '%s: %d != %d' % (name, len(a), expected)

arr_len('weather_weekdays_short', 7)
arr_len('weather_months_short', 12)
arr_len('weather_conditions', 15)
arr_len('weather_tile_labels', 6)
arr_len('climate_states', 17)
arr_len('climate_value_labels', 3)
arr_len('climate_control_labels', 5)
arr_len('climate_option_labels', 26)
arr_len('climate_mini_labels', 7)
arr_len('cover_labels', 7)
arr_len('cover_states', 6)
arr_len('weekday_names', 7)
arr_len('timezone_group_labels', 6)
arr_len('timezone_labels', 29)
arr_len('binary_sensor_labels', 8)
arr_len('binary_sensor_states', 36)
arr_len('editable_labels', 19)
arr_len('device_labels', 42)
arr_len('lock_states', 9)
arr_len('alarm_states', 12)
arr_len('calendar_labels', 25)
arr_len('month_names', 12)
arr_len('vacuum_labels', 17)
arr_len('vacuum_states', 8)
arr_len('power_flow_labels', 16)
arr_len('entity_picker_labels', 11)
arr_len('entity_kind_labels', 24)
arr_len('icon_picker_labels', 6)
arr_len('month_names_in_date', 12)
arr_len('energy_period_labels', 3)
print('All locale array sizes OK')
