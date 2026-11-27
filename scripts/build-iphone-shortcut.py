#!/usr/bin/env python3
"""Adapt the shared iPhone capture flow; never embed a user's credentials."""
from pathlib import Path
import copy
import plistlib
import uuid

root = Path(__file__).resolve().parents[1]
source = plistlib.loads((root / 'shortcuts/source-shared.plist').read_bytes())
actions = source['WFWorkflowActions']

def attachment(identifier, name):
    return {'WFSerializationType': 'WFTextTokenAttachment', 'Value': {'Type': 'ActionOutput', 'OutputUUID': identifier, 'OutputName': name}}

def text(identifier, name='文本', prefix='', suffix=''):
    return {'WFSerializationType': 'WFTextTokenString', 'Value': {'string': prefix + '\ufffc' + suffix,
        'attachmentsByRange': {f'{{{len(prefix)}, 1}}': {'Type': 'ActionOutput', 'OutputUUID': identifier, 'OutputName': name}}}}

def plain(value):
    return {'WFSerializationType': 'WFTextTokenString', 'Value': {'string': value}}

def identifier():
    return str(uuid.uuid4()).upper()

def action(name, parameters):
    return {'WFWorkflowActionIdentifier': 'is.workflow.actions.' + name, 'WFWorkflowActionParameters': parameters}

selected = [copy.deepcopy(actions[index]) for index in [0, 3, 1, 4, 5, 6, 7, 9]]
base_id = selected[0]['WFWorkflowActionParameters']['UUID']
key_id = selected[1]['WFWorkflowActionParameters']['UUID']
selected[2]['WFWorkflowActionParameters']['WFTextActionText'] = text(base_id, suffix='shortcut/api/recognize')
request = selected[7]['WFWorkflowActionParameters']
request.pop('WFRequestVariable', None)
request['WFHTTPHeaders']['Value']['WFDictionaryFieldValueItems'].append({
    'WFItemType': 0, 'WFKey': plain('Authorization'), 'WFValue': text(key_id, prefix='Bearer '),
})
request['WFJSONValues']['Value']['WFDictionaryFieldValueItems'] = [request['WFJSONValues']['Value']['WFDictionaryFieldValueItems'][0]]
response_id = request['UUID']
review_id, count_id, error_id, group_id = (identifier() for _ in range(4))
selected.extend([
    action('getvalueforkey', {'UUID': review_id, 'WFDictionaryKey': 'review_url', 'WFInput': attachment(response_id, 'URL的内容')}),
    action('count', {'UUID': count_id, 'Input': attachment(review_id, '字典值'), 'WFCountType': 'Characters'}),
    action('conditional', {'GroupingIdentifier': group_id, 'WFCondition': 4, 'WFControlFlowMode': 0,
        'WFInput': {'Type': 'Variable', 'Variable': attachment(count_id, '计数')}, 'WFNumberValue': '0'}),
    action('getvalueforkey', {'UUID': error_id, 'WFDictionaryKey': 'error', 'WFInput': attachment(response_id, 'URL的内容')}),
    action('notification', {'UUID': identifier(), 'WFNotificationActionBody': text(error_id, '字典值', prefix='截图记账未完成：')}),
    action('exit', {}),
    action('conditional', {'GroupingIdentifier': group_id, 'WFControlFlowMode': 1}),
    action('openurl', {'WFInput': attachment(review_id, '字典值')}),
    action('conditional', {'GroupingIdentifier': group_id, 'WFControlFlowMode': 2}),
])
metadata = {key: copy.deepcopy(value) for key, value in source.items() if key not in ['WFWorkflowActions', 'WFWorkflowImportQuestions']}
metadata.update({'WFWorkflowName': 'EasyAccounts 截图记账', 'WFWorkflowTypes': ['WFWorkflowTypeShowInSearch'], 'WFWorkflowActions': selected})
metadata['WFWorkflowImportQuestions'] = [
    {'ActionIndex': 0, 'Category': 'Parameter', 'DefaultValue': '', 'ParameterKey': 'WFTextActionText', 'Text': '粘贴 EasyAccounts 首页地址，末尾保留 /，例如 http://Mac的局域网IP:10669/'},
    {'ActionIndex': 1, 'Category': 'Parameter', 'DefaultValue': '', 'ParameterKey': 'WFTextActionText', 'Text': '粘贴本机提供的截图记账连接码'},
]
folder = root / 'shortcuts'
folder.mkdir(exist_ok=True)
(folder / 'EasyAccounts-截图记账.unsigned.shortcut').write_bytes(plistlib.dumps(metadata, fmt=plistlib.FMT_BINARY, sort_keys=False))
assert selected[0]['WFWorkflowActionParameters']['WFTextActionText'] == ''
assert selected[1]['WFWorkflowActionParameters']['WFTextActionText'] == ''
print(f'Generated {len(selected)} actions, two setup questions, and failure notification; no credentials embedded.')
