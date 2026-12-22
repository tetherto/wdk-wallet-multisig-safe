// Copyright 2024 Tether Operations Limited
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

'use strict'

import { readFileSync } from 'node:fs'

import * as bip39 from 'bip39'

import { TypedDataEncoder } from 'ethers'

import { AbstractionKitError, ENTRYPOINT_V6, Erc7677Paymaster } from 'abstractionkit'

import { afterEach, beforeEach, describe, expect, test, jest } from '@jest/globals'

import { InvalidSignerError, MaximumFeeExceededError, ValueError } from '@tetherto/wdk-wallet'

import { WalletAccountEvm } from '@tetherto/wdk-wallet-evm'

import {
  WalletAccountMultisigSafe,
  WalletAccountReadOnlyMultisigSafe,
  ConfigurationError
} from '../index.js'

const SEED_PHRASE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'
const SEED = bip39.mnemonicToSeedSync(SEED_PHRASE)

const ACCOUNT = {
  index: 0,
  path: "m/44'/60'/0'/0/0",
  address: '0x9858EfFD232B4033E47d90003D41EC34EcaEda94'
}

const ACCOUNT_2 = {
  address: '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC'
}

const MOCK_CONFIG = {
  provider: 'https://rpc.dummy-network.example/v3/dummy-key',
  bundlerUrl: 'https://bundler.dummy-network.example/rpc?apikey=dummy-key',
  chainId: 11155111n
}

const MOCK_SAFE_ADDRESS = '0x1234567890123456789012345678901234567890'
const MOCK_SAFE_OP_HASH = '0xabcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890'
const MOCK_USER_OP_HASH = '0x1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef'
const MOCK_TX_HASH = '0xfedcba0987654321fedcba0987654321fedcba0987654321fedcba0987654321'
const MOCK_MESSAGE_HASH = '0xdeadbeef1234567890abcdef1234567890abcdef1234567890abcdef12345678'
const MOCK_FEE = 350000000000000n
const VALID_SIGNATURE = '0x' + '11'.repeat(65)
const EIP1271_MAGIC_VALUE = '0x1626ba7e'

const MOCK_MESSAGE_EIP712 = {
  domain: { chainId: 11155111, verifyingContract: MOCK_SAFE_ADDRESS },
  types: { SafeMessage: [{ type: 'bytes', name: 'message' }] },
  messageValue: { message: '0x' + 'ab'.repeat(32) }
}
const EXPECTED_MESSAGE_HASH = TypedDataEncoder.hash(
  MOCK_MESSAGE_EIP712.domain,
  MOCK_MESSAGE_EIP712.types,
  MOCK_MESSAGE_EIP712.messageValue
)

const MOCK_SAFE_OP_TYPED_DATA = {
  domain: { chainId: 11155111, verifyingContract: MOCK_SAFE_ADDRESS },
  types: { SafeOp: [{ type: 'address', name: 'safe' }] },
  messageValue: { safe: MOCK_SAFE_ADDRESS }
}

const DUMMY_TX_HASH_DEPLOYMENT = '0x' + 'ab'.repeat(32)

class DummyProvider {
  async request ({ method }) {
    switch (method) {
      case 'eth_chainId': return '0xaa36a7'
      case 'eth_getCode': return '0x'
      case 'eth_estimateGas': return '0x493e0'
      case 'eth_maxPriorityFeePerGas': return '0x3b9aca00'
      case 'eth_gasPrice': return '0x3b9aca00'
      case 'eth_blockNumber': return '0x1'
      case 'eth_getBlockByNumber': return { number: '0x1', hash: '0x' + '11'.repeat(32), parentHash: '0x' + '00'.repeat(32), timestamp: '0x1', baseFeePerGas: '0x3b9aca00', gasLimit: '0x1c9c380', gasUsed: '0x0', miner: '0x' + '00'.repeat(20), difficulty: '0x0', nonce: '0x0000000000000000', extraData: '0x', transactions: [] }
      case 'eth_getTransactionCount': return '0x0'
      case 'eth_sendRawTransaction': return DUMMY_TX_HASH_DEPLOYMENT
    }
  }
}

const createMockSmartAccount = (overrides = {}) => ({
  getOwners: jest.fn().mockResolvedValue([ACCOUNT.address]),
  getThreshold: jest.fn().mockResolvedValue(1),
  getSafeMessageEip712Data: jest.fn().mockReturnValue(MOCK_MESSAGE_EIP712),
  createStandardAddOwnerWithThresholdMetaTransaction: jest.fn().mockReturnValue({ to: MOCK_SAFE_ADDRESS, value: 0n, data: '0xaddowner' }),
  createRemoveOwnerMetaTransaction: jest.fn().mockResolvedValue({ to: MOCK_SAFE_ADDRESS, value: 0n, data: '0xremoveowner' }),
  createStandardRemoveOwnerMetaTransaction: jest.fn().mockReturnValue({ to: MOCK_SAFE_ADDRESS, value: 0n, data: '0xremoveowner' }),
  createSwapOwnerMetaTransactions: jest.fn().mockResolvedValue([{ to: MOCK_SAFE_ADDRESS, value: 0n, data: '0xswapowner' }]),
  createChangeThresholdMetaTransaction: jest.fn().mockReturnValue({ to: MOCK_SAFE_ADDRESS, value: 0n, data: '0xchangethreshold' }),
  ...overrides
})

const DUMMY_USER_OPERATION = {
  sender: MOCK_SAFE_ADDRESS,
  nonce: '0',
  initCode: '0x',
  callData: '0x',
  callGasLimit: '100000',
  verificationGasLimit: '100000',
  preVerificationGas: '50000',
  maxFeePerGas: '1000000000',
  maxPriorityFeePerGas: '1000000000',
  paymasterAndData: '0x',
  paymasterVerificationGasLimit: '0',
  paymasterPostOpGasLimit: '0'
}

const createMockCoordinator = (overrides = {}) => ({
  submitProposal: jest.fn().mockResolvedValue(undefined),
  getProposal: jest.fn().mockResolvedValue({
    confirmations: [{ owner: ACCOUNT.address }],
    userOperation: DUMMY_USER_OPERATION,
    preparedSignature: '0xpreparedsignature'
  }),
  confirmProposal: jest.fn().mockResolvedValue(undefined),
  submitMessage: jest.fn().mockResolvedValue(undefined),
  confirmMessage: jest.fn().mockResolvedValue(undefined),
  getMessage: jest.fn().mockResolvedValue({
    messageHash: MOCK_MESSAGE_HASH,
    message: 'Hello!',
    confirmations: [{ owner: ACCOUNT.address }],
    preparedSignature: '0xmessagesignature'
  }),
  ...overrides
})

const createMockBundler = () => ({
  sendUserOperation: jest.fn().mockResolvedValue(MOCK_USER_OP_HASH)
})

describe('WalletAccountMultisigSafe', () => {
  let account

  beforeEach(() => {
    account = new WalletAccountMultisigSafe(SEED_PHRASE, "0'/0/0", {
      ...MOCK_CONFIG,
      safeOptions: {
        owners: [ACCOUNT.address],
        threshold: 1
      }
    })
  })

  afterEach(() => {
    if (account) {
      account.dispose()
    }
  })

  describe('constructor', () => {
    test('should successfully initialize with seed phrase and path', async () => {
      expect(await account.getSignerAddress()).toBe(ACCOUNT.address)
    })

    test('should successfully initialize an account from an existing WalletAccountEvm', async () => {
      const ownerAccount = new WalletAccountEvm(SEED_PHRASE, "0'/0/0", { provider: MOCK_CONFIG.provider })
      const externalAccount = new WalletAccountMultisigSafe(ownerAccount, {
        ...MOCK_CONFIG,
        safeOptions: {
          owners: [ACCOUNT.address],
          threshold: 1
        }
      })

      expect(externalAccount.path).toBe(ACCOUNT.path)
      expect(await externalAccount.getSignerAddress()).toBe(ACCOUNT.address)

      externalAccount.dispose()
      ownerAccount.dispose()
    })

    test('should successfully initialize an account from a WalletAccountEvm backed by a private key', async () => {
      const PRIVATE_KEY = '0x1ab42cc412b618bdea3a599e3c9bae199ebf030895b039e9db1e30dafb12b727'

      const ownerAccount = WalletAccountEvm.fromPrivateKey(PRIVATE_KEY, { provider: MOCK_CONFIG.provider })
      const externalAccount = new WalletAccountMultisigSafe(ownerAccount, {
        ...MOCK_CONFIG,
        safeOptions: {
          owners: [ACCOUNT.address],
          threshold: 1
        }
      })

      expect(externalAccount.path).toBeNull()
      expect(await externalAccount.getSignerAddress()).toBe(ACCOUNT.address)

      externalAccount.dispose()
      ownerAccount.dispose()
    })

    test('should accept an owner account that is not an instance of the WalletAccountEvm class resolved by this module', async () => {
      class DummyOwnerAccount {
        async getAddress () { return ACCOUNT_2.address }
      }

      const ownerAccount = new DummyOwnerAccount()
      const externalAccount = new WalletAccountMultisigSafe(ownerAccount, {
        ...MOCK_CONFIG,
        safeOptions: {
          owners: [ACCOUNT_2.address],
          threshold: 1
        }
      })

      expect(await externalAccount.getSignerAddress()).toBe(ACCOUNT_2.address)

      externalAccount.dispose()
    })

    test('should successfully initialize with ERC-20 paymaster options', () => {
      const erc20Account = new WalletAccountMultisigSafe(SEED_PHRASE, "0'/0/0", {
        ...MOCK_CONFIG,
        paymasterUrl: 'https://paymaster.dummy-network.example/rpc?apikey=dummy-key',
        paymasterTokenAddress: '0x1234567890abcdef1234567890abcdef12345678',
        safeOptions: {
          owners: [ACCOUNT.address],
          threshold: 1
        }
      })

      expect(erc20Account._config.paymasterTokenAddress).toBe('0x1234567890abcdef1234567890abcdef12345678')
      expect(erc20Account._config.isSponsored).toBeUndefined()
      erc20Account.dispose()
    })

    test('should successfully initialize with sponsored paymaster and sponsorshipPolicyId', () => {
      const sponsoredAccount = new WalletAccountMultisigSafe(SEED_PHRASE, "0'/0/0", {
        ...MOCK_CONFIG,
        paymasterUrl: 'https://paymaster.dummy-network.example/rpc?apikey=sponsor-key',
        isSponsored: true,
        sponsorshipPolicyId: 'sp_my_policy_123',
        safeOptions: {
          owners: [ACCOUNT.address],
          threshold: 1
        }
      })

      expect(sponsoredAccount._config.isSponsored).toBe(true)
      expect(sponsoredAccount._config.sponsorshipPolicyId).toBe('sp_my_policy_123')
      sponsoredAccount.dispose()
    })

    test('should successfully initialize with ExistingSafeOptions', () => {
      const existingAccount = new WalletAccountMultisigSafe(SEED_PHRASE, "0'/0/0", {
        ...MOCK_CONFIG,
        safeOptions: {
          safeAddress: MOCK_SAFE_ADDRESS
        }
      })

      expect(existingAccount._safeAddress).toBe(MOCK_SAFE_ADDRESS)
      existingAccount.dispose()
    })

    test('should successfully initialize with PredictedSafeOptions including saltNonce', () => {
      const predictedAccount = new WalletAccountMultisigSafe(SEED_PHRASE, "0'/0/0", {
        ...MOCK_CONFIG,
        safeOptions: {
          owners: [ACCOUNT.address],
          threshold: 1,
          saltNonce: '0x1234'
        }
      })

      expect(predictedAccount._config.safeOptions.saltNonce).toBe('0x1234')
      predictedAccount.dispose()
    })
  })

  describe('path', () => {
    test('should return the full derivation path', () => {
      expect(account.path).toBe(ACCOUNT.path)
    })
  })

  describe('keyPair', () => {
    test('should return deterministic key pair with privateKey and publicKey', () => {
      const keyPair = account.keyPair

      expect(keyPair).toBeDefined()
      expect(Buffer.from(keyPair.privateKey).toString('hex')).toBe('1ab42cc412b618bdea3a599e3c9bae199ebf030895b039e9db1e30dafb12b727')
      expect(Buffer.from(keyPair.publicKey).toString('hex')).toBe('0237b0bb7a8288d38ed49a524b5dc98cff3eb5ca824c9f9dc0dfdb3d9cd600f299')
    })
  })

  describe('getSignerAddress', () => {
    test('should return the correct EOA address', async () => {
      const address = await account.getSignerAddress()

      expect(address).toBe(ACCOUNT.address)
    })
  })

  describe('validateSignerIsOwner', () => {
    test('should throw an invalid signer error if the signer is not an owner of the safe', async () => {
      account._safeAddress = MOCK_SAFE_ADDRESS
      account._owners = [ACCOUNT_2.address]

      await expect(account.validateSignerIsOwner())
        .rejects.toThrow(new InvalidSignerError(`Signer ${ACCOUNT.address} is not an owner of Safe ${MOCK_SAFE_ADDRESS}. Current owners: ${ACCOUNT_2.address}`))
    })
  })

  describe('sign', () => {
    test('should return signature string', async () => {
      account._getSmartAccount = jest.fn().mockResolvedValue(createMockSmartAccount())
      account._signTypedData = jest.fn().mockResolvedValue('0xmocksignature')
      account._coordinator = createMockCoordinator()
      account._safeAddress = MOCK_SAFE_ADDRESS
      account._threshold = 1
      account.validateSignerIsOwner = jest.fn().mockResolvedValue(undefined)

      const result = await account.sign('Hello!')

      expect(result).toBe('0xmocksignature')
    })
  })

  describe('verify', () => {
    test('should return true for valid signature', async () => {
      account._provider = { request: jest.fn().mockResolvedValue(EIP1271_MAGIC_VALUE + '0'.repeat(56)) }
      account._safeAddress = MOCK_SAFE_ADDRESS

      const result = await account.verify('Hello!', VALID_SIGNATURE)

      expect(result).toBe(true)
    })

    test('should return false for invalid signature', async () => {
      account._provider = { request: jest.fn().mockResolvedValue('0x' + '0'.repeat(64)) }
      account._safeAddress = MOCK_SAFE_ADDRESS

      const result = await account.verify('Hello!', VALID_SIGNATURE)

      expect(result).toBe(false)
    })
  })

  describe('proposeMessage', () => {
    test('should propose new message and return MessageProposal', async () => {
      const mockCoordinator = createMockCoordinator({
        getMessage: jest.fn().mockResolvedValue({
          messageHash: EXPECTED_MESSAGE_HASH,
          message: 'Hello!',
          confirmations: [{ owner: ACCOUNT.address }],
          preparedSignature: null
        })
      })
      account._getSmartAccount = jest.fn().mockResolvedValue(createMockSmartAccount())
      account._signTypedData = jest.fn().mockResolvedValue('0xmocksignature')
      account._coordinator = mockCoordinator
      account._safeAddress = MOCK_SAFE_ADDRESS
      account._threshold = 1
      account.validateSignerIsOwner = jest.fn().mockResolvedValue(undefined)

      const result = await account.proposeMessage('Hello!')

      expect(result.messageId).toBe(EXPECTED_MESSAGE_HASH)
      expect(result.message).toBe('Hello!')
      expect(result.signature).toBe('0xmocksignature')
      expect(result.confirmations).toBe(1)
      expect(result.threshold).toBe(1)
      expect(result.combinedSignature).toBeNull()
      expect(mockCoordinator.submitMessage).toHaveBeenCalledWith(
        MOCK_SAFE_ADDRESS,
        EXPECTED_MESSAGE_HASH,
        { message: 'Hello!', signature: '0xmocksignature' }
      )
    })
  })

  describe('approveMessageProposal', () => {
    test('should approve existing message and return MessageProposal', async () => {
      const mockCoordinator = createMockCoordinator({
        getMessage: jest.fn()
          .mockResolvedValueOnce({
            message: 'Hello!',
            confirmations: [{ owner: ACCOUNT.address }],
            preparedSignature: null
          })
          .mockResolvedValueOnce({
            messageHash: EXPECTED_MESSAGE_HASH,
            message: 'Hello!',
            confirmations: [{ owner: ACCOUNT.address }, { owner: ACCOUNT_2.address }],
            preparedSignature: '0xcombinedsig'
          })
      })
      account._getSmartAccount = jest.fn().mockResolvedValue(createMockSmartAccount())
      account._signTypedData = jest.fn().mockResolvedValue('0xmocksignature')
      account._coordinator = mockCoordinator
      account._safeAddress = MOCK_SAFE_ADDRESS
      account._threshold = 2
      account.validateSignerIsOwner = jest.fn().mockResolvedValue(undefined)

      const result = await account.approveMessageProposal(EXPECTED_MESSAGE_HASH)

      expect(result.messageId).toBe(EXPECTED_MESSAGE_HASH)
      expect(result.message).toBe('Hello!')
      expect(result.signature).toBe('0xmocksignature')
      expect(result.confirmations).toBe(2)
      expect(result.threshold).toBe(2)
      expect(result.combinedSignature).toBe('0xcombinedsig')
      expect(mockCoordinator.confirmMessage).toHaveBeenCalledWith(
        EXPECTED_MESSAGE_HASH,
        '0xmocksignature'
      )
    })

    test('should throw and not sign or confirm when the returned message does not hash to the requested id', async () => {
      const mockCoordinator = createMockCoordinator()
      account._getSmartAccount = jest.fn().mockResolvedValue(createMockSmartAccount())
      account._signTypedData = jest.fn().mockResolvedValue('0xmocksignature')
      account._coordinator = mockCoordinator
      account._safeAddress = MOCK_SAFE_ADDRESS
      account._threshold = 2
      account.validateSignerIsOwner = jest.fn().mockResolvedValue(undefined)

      await expect(account.approveMessageProposal(MOCK_MESSAGE_HASH))
        .rejects.toThrow(`Message returned by the coordinator does not hash to the requested id: ${MOCK_MESSAGE_HASH}`)
      expect(account._signTypedData).not.toHaveBeenCalled()
      expect(mockCoordinator.confirmMessage).not.toHaveBeenCalled()
    })
  })

  describe('dispose', () => {
    test('should clear sensitive data', () => {
      const testAccount = new WalletAccountMultisigSafe(SEED_PHRASE, "0'/0/0", {
        ...MOCK_CONFIG,
        safeOptions: {
          owners: [ACCOUNT.address],
          threshold: 1
        }
      })

      testAccount.dispose()

      expect(testAccount._signerAccount).toBe(null)
      expect(testAccount._coordinator).toBe(null)
    })

    test('should not dispose a caller-supplied wallet-evm account', async () => {
      const EXPECTED_SIGNATURE = '0x873e1cfa87ff824e5760b0018e2e882dda861d3ab6f16764f36dbe5016b7bc7a78e0531be068a8614fb74d8e65ad43d0a12acbdcf89858c52fb3df3d5ffa5e1d1c'

      const ownerAccount = new WalletAccountEvm(SEED_PHRASE, "0'/0/0", { provider: MOCK_CONFIG.provider })
      const testAccount = new WalletAccountMultisigSafe(ownerAccount, {
        ...MOCK_CONFIG,
        safeOptions: {
          owners: [ACCOUNT.address],
          threshold: 1
        }
      })

      testAccount.dispose()

      expect(await ownerAccount.sign('Hello world!')).toBe(EXPECTED_SIGNATURE)

      ownerAccount.dispose()
    })

    test('should be safe to call dispose twice on an account built from a WalletAccountEvm', () => {
      const ownerAccount = new WalletAccountEvm(SEED_PHRASE, "0'/0/0", { provider: MOCK_CONFIG.provider })
      const testAccount = new WalletAccountMultisigSafe(ownerAccount, {
        ...MOCK_CONFIG,
        safeOptions: {
          owners: [ACCOUNT.address],
          threshold: 1
        }
      })

      testAccount.dispose()

      expect(() => testAccount.dispose()).not.toThrow()

      ownerAccount.dispose()
    })

    test('should be safe to call dispose twice', () => {
      const testAccount = new WalletAccountMultisigSafe(SEED_PHRASE, "0'/0/0", {
        ...MOCK_CONFIG,
        safeOptions: {
          owners: [ACCOUNT.address],
          threshold: 1
        }
      })

      testAccount.dispose()

      expect(() => testAccount.dispose()).not.toThrow()
    })
  })

  describe('toReadOnlyAccount', () => {
    test('should return a WalletAccountReadOnlyMultisigSafe instance', async () => {
      account._safeAddress = MOCK_SAFE_ADDRESS

      const readOnlyAccount = await account.toReadOnlyAccount()

      expect(readOnlyAccount).toBeInstanceOf(WalletAccountReadOnlyMultisigSafe)
      expect(readOnlyAccount._config.provider).toBe(MOCK_CONFIG.provider)
      expect(readOnlyAccount._config.chainId).toBe(MOCK_CONFIG.chainId)
      expect(readOnlyAccount._config.safeOptions.safeAddress).toBe(MOCK_SAFE_ADDRESS)
    })
  })

  describe('approveProposal', () => {
    test('should approve a proposal as the Safe Transaction Service returns it', async () => {
      const PROPOSAL = JSON.parse(readFileSync(new URL('./fixtures/safe-tx-service-pending-sepolia.json', import.meta.url), 'utf8'))
      const EXPECTED_SIGNATURE = '0x8c7207da121aaf13f8ccc67f42804c3046c7b849d220e5f6bc48f640ba4050fc19fba6f80b9b7f82b64dbc66994651642f5728b6759add48d12b44b0d24d0f691c'
      const mockCoordinator = createMockCoordinator({ getProposal: jest.fn().mockResolvedValue(PROPOSAL) })
      account._coordinator = mockCoordinator
      account._threshold = 2
      account.validateSignerIsOwner = jest.fn().mockResolvedValue(undefined)

      const result = await account.approveProposal(PROPOSAL.safeOperationHash)

      expect(mockCoordinator.confirmProposal).toHaveBeenCalledWith(PROPOSAL.safeOperationHash, EXPECTED_SIGNATURE)
      expect(result).toEqual({ proposalId: PROPOSAL.safeOperationHash, confirmations: 1, threshold: 2, status: 'pending' })
    })

    test('should approve a native-coins proposal as the Safe Transaction Service returns it', async () => {
      const PROPOSAL = JSON.parse(readFileSync(new URL('./fixtures/safe-tx-service-native-sepolia.json', import.meta.url), 'utf8'))
      const EXPECTED_SIGNATURE = '0x3e69b8b183ac5329518adb4a14b12ec52893fbac1e52e307b105409c3cfdd9c33993e0a2685f949c72708c5f30ce382f85134798205a0e35695e3ca85e0f33d41c'
      const mockCoordinator = createMockCoordinator({ getProposal: jest.fn().mockResolvedValue(PROPOSAL) })
      account._coordinator = mockCoordinator
      account._threshold = 2
      account.validateSignerIsOwner = jest.fn().mockResolvedValue(undefined)

      await account.approveProposal(PROPOSAL.safeOperationHash)

      expect(mockCoordinator.confirmProposal).toHaveBeenCalledWith(PROPOSAL.safeOperationHash, EXPECTED_SIGNATURE)
    })

    test('should return approval result with confirmations', async () => {
      const mockCoordinator = createMockCoordinator({
        getProposal: jest.fn().mockResolvedValue({
          confirmations: [{ owner: ACCOUNT.address }, { owner: ACCOUNT_2.address }],
          userOperation: { nonce: '0' },
          preparedSignature: '0xsignature'
        })
      })
      account._coordinator = mockCoordinator
      account._getProposalId = jest.fn().mockReturnValue(MOCK_SAFE_OP_HASH)
      account._getProposalTypedData = jest.fn().mockReturnValue(MOCK_SAFE_OP_TYPED_DATA)
      account._signTypedData = jest.fn().mockResolvedValue('0xrawsig')
      account._threshold = 2
      account.validateSignerIsOwner = jest.fn().mockResolvedValue(undefined)

      const result = await account.approveProposal(MOCK_SAFE_OP_HASH)

      expect(result.confirmations).toBe(2)
    })

    test('should call confirmProposal on coordinator', async () => {
      const mockCoordinator = createMockCoordinator()
      account._coordinator = mockCoordinator
      account._getProposalId = jest.fn().mockReturnValue(MOCK_SAFE_OP_HASH)
      account._getProposalTypedData = jest.fn().mockReturnValue(MOCK_SAFE_OP_TYPED_DATA)
      account._signTypedData = jest.fn().mockResolvedValue('0xrawsig')
      account._threshold = 1
      account.validateSignerIsOwner = jest.fn().mockResolvedValue(undefined)

      await account.approveProposal(MOCK_SAFE_OP_HASH)

      expect(mockCoordinator.confirmProposal).toHaveBeenCalledWith(MOCK_SAFE_OP_HASH, '0xrawsig')
    })

    test('should throw and not sign or confirm when the returned proposal does not hash to the requested id', async () => {
      const mockCoordinator = createMockCoordinator()
      account._coordinator = mockCoordinator
      account._getProposalId = jest.fn().mockReturnValue(MOCK_USER_OP_HASH)
      account._getProposalTypedData = jest.fn().mockReturnValue(MOCK_SAFE_OP_TYPED_DATA)
      account._signTypedData = jest.fn().mockResolvedValue('0xrawsig')
      account._threshold = 1
      account.validateSignerIsOwner = jest.fn().mockResolvedValue(undefined)

      await expect(account.approveProposal(MOCK_SAFE_OP_HASH))
        .rejects.toThrow(`Proposal returned by the coordinator does not hash to the requested id: ${MOCK_SAFE_OP_HASH}`)
      expect(account._signTypedData).not.toHaveBeenCalled()
      expect(mockCoordinator.confirmProposal).not.toHaveBeenCalled()
    })
  })

  describe('rejectProposal', () => {
    test('should return rejection result with proposalId', async () => {
      const mockCoordinator = createMockCoordinator({
        getProposal: jest.fn().mockResolvedValue({
          confirmations: [{ owner: ACCOUNT.address }],
          userOperation: { nonce: '5' },
          preparedSignature: '0xsignature'
        })
      })
      account._coordinator = mockCoordinator
      account._createSafeOperation = jest.fn().mockResolvedValue({ userOp: {}, smartAccount: createMockSmartAccount(), chainId: 11155111n })
      account._getProposalId = jest.fn().mockReturnValue(MOCK_SAFE_OP_HASH)
      account._getProposalTypedData = jest.fn().mockReturnValue(MOCK_SAFE_OP_TYPED_DATA)
      account._safeAddress = MOCK_SAFE_ADDRESS
      account._threshold = 1
      account.validateSignerIsOwner = jest.fn().mockResolvedValue(undefined)

      const result = await account.rejectProposal(MOCK_SAFE_OP_HASH)

      expect(result.proposalId).toBe(MOCK_SAFE_OP_HASH)
      expect(result.confirmations).toBe(1)
      expect(result.threshold).toBe(1)
    })

    test('should pass customNonce from original proposal', async () => {
      const mockCoordinator = createMockCoordinator({
        getProposal: jest.fn().mockResolvedValue({
          confirmations: [{ owner: ACCOUNT.address }],
          userOperation: { nonce: '42' },
          preparedSignature: '0xsignature'
        })
      })
      account._coordinator = mockCoordinator
      account._createSafeOperation = jest.fn().mockResolvedValue({ userOp: {}, smartAccount: createMockSmartAccount(), chainId: 11155111n })
      account._getProposalId = jest.fn().mockReturnValue(MOCK_SAFE_OP_HASH)
      account._getProposalTypedData = jest.fn().mockReturnValue(MOCK_SAFE_OP_TYPED_DATA)
      account._safeAddress = MOCK_SAFE_ADDRESS
      account._threshold = 1
      account.validateSignerIsOwner = jest.fn().mockResolvedValue(undefined)

      await account.rejectProposal(MOCK_SAFE_OP_HASH)

      expect(account._createSafeOperation).toHaveBeenCalledWith(
        expect.objectContaining({ to: MOCK_SAFE_ADDRESS, value: '0', data: '0x' }),
        { customNonce: 42n },
        undefined
      )
    })

    test('should throw if proposal not found', async () => {
      account._coordinator = createMockCoordinator({
        getProposal: jest.fn().mockResolvedValue(null)
      })
      account._safeAddress = MOCK_SAFE_ADDRESS

      await expect(account.rejectProposal(MOCK_SAFE_OP_HASH))
        .rejects.toThrow(`SafeOperation not found: ${MOCK_SAFE_OP_HASH}`)
    })

    test('should throw and not propose a rejection when the returned proposal does not hash to the requested id', async () => {
      const mockCoordinator = createMockCoordinator({
        getProposal: jest.fn().mockResolvedValue({
          confirmations: [{ owner: ACCOUNT.address }],
          userOperation: { nonce: '123456789' },
          preparedSignature: '0xsignature'
        })
      })
      account._coordinator = mockCoordinator
      account._createSafeOperation = jest.fn()
      account._getProposalId = jest.fn().mockReturnValue(MOCK_USER_OP_HASH)
      account._safeAddress = MOCK_SAFE_ADDRESS
      account._threshold = 1
      account.validateSignerIsOwner = jest.fn().mockResolvedValue(undefined)

      await expect(account.rejectProposal(MOCK_SAFE_OP_HASH))
        .rejects.toThrow(`Proposal returned by the coordinator does not hash to the requested id: ${MOCK_SAFE_OP_HASH}`)
      expect(account._createSafeOperation).not.toHaveBeenCalled()
      expect(mockCoordinator.submitProposal).not.toHaveBeenCalled()
    })

    test('should throw if original proposal has no nonce', async () => {
      account._coordinator = createMockCoordinator({
        getProposal: jest.fn().mockResolvedValue({
          confirmations: [{ owner: ACCOUNT.address }],
          userOperation: {}
        })
      })
      account._safeAddress = MOCK_SAFE_ADDRESS

      await expect(account.rejectProposal(MOCK_SAFE_OP_HASH))
        .rejects.toThrow('Cannot reject: original proposal has no nonce')
    })
  })

  describe('executeProposal', () => {
    const PAYMASTER_URL = 'https://api.candide.dev/paymaster/v3/sepolia/dummy-key'
    const PAYMASTER_TOKEN_ADDRESS = '0xd077A400968890Eacc75cdc901F0356c943e4fDb'
    const DUMMY_TOKEN_USER_OPERATION = JSON.parse(readFileSync(new URL('./fixtures/candide-token-sepolia.json', import.meta.url), 'utf8')).userOperation
    const DUMMY_GET_TOKENS_RESULT = '0x000000000000000000000000000000000000000000000000000000000000002000000000000000000000000000000000000000000000000000000000000000010000000000000000000000000000000000000000000000000000000000000020000000000000000000000000d077a400968890eacc75cdc901f0356c943e4fdb000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000a000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000005afd67f2dc0e1b2e0000000000000000000000000000000000000000000000000000000000000000000000'

    test('should send the operation the Safe Transaction Service returns as a UserOperation', async () => {
      const PROPOSAL = JSON.parse(readFileSync(new URL('./fixtures/safe-tx-service-approved-sepolia.json', import.meta.url), 'utf8'))
      const EXPECTED_USER_OPERATION = {
        sender: '0x9cdD9C30B342997D6465aa2256dCF530e1e74bC4',
        nonce: 8n,
        initCode: '0x',
        callData: '0x541d63c8000000000000000000000000000000000000000000000000000000000000dead0000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000008000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000',
        callGasLimit: 20717n,
        verificationGasLimit: 348411n,
        preVerificationGas: 151069n,
        maxFeePerGas: 12n,
        maxPriorityFeePerGas: 3n,
        paymasterAndData: '0x36f4aa64673568782461bf03c75462f8ef0a1b76020000006b0f7eb59957344ab8ebaabc6668b9f0ce3905a82caedcb644cc701381eed1f6f648665b5dad2a0ee07532470a4cd98989fbab9c3d0a6879d794d1cf6f7bcaade74e6c1f1c',
        signature: '0x00000000000000000000000012bb63ad222231c6a5b0bc6f3e8aec21556969ae314bf7edebe59af43bd8b6b86c585192b0a570f7a056af83b03a0b4f5942408f3ff3543f8a473c9845036fc61cb11f53426212f7a3e1918cd8711f23dab01dd5754ec34ae975d919d1d667da8c7b09e3aca336fc4016f200aca630434ff33095e501c54381ad0909c1d1ee4fd51c'
      }
      const bundler = createMockBundler()
      account._coordinator = createMockCoordinator({ getProposal: jest.fn().mockResolvedValue(PROPOSAL) })
      account._getBundler = jest.fn().mockReturnValue(bundler)
      account._threshold = 2

      const result = await account.executeProposal(PROPOSAL.safeOperationHash)

      expect(bundler.sendUserOperation).toHaveBeenCalledWith(EXPECTED_USER_OPERATION, '0x5FF137D4b0FDCD49DcA30c7CF57E578a026d2789')
      expect(result).toEqual({ hash: MOCK_USER_OP_HASH, fee: 0n })
    })

    test('should return the execution hash and the fee in wei when the Safe pays with native coins', async () => {
      const EXPECTED_FEE = 250000000000000n

      account._coordinator = createMockCoordinator()
      account._getProposalId = jest.fn().mockReturnValue(MOCK_SAFE_OP_HASH)
      account._getProposalTypedData = jest.fn().mockReturnValue(MOCK_SAFE_OP_TYPED_DATA)
      account._getBundler = jest.fn().mockReturnValue(createMockBundler())
      account._threshold = 1

      const result = await account.executeProposal(MOCK_SAFE_OP_HASH)

      expect(result).toEqual({ hash: MOCK_USER_OP_HASH, fee: EXPECTED_FEE })
    })

    describe('when the Safe pays gas with a paymaster token', () => {

      let erc20Account

      beforeEach(() => {
        erc20Account = new WalletAccountMultisigSafe(SEED_PHRASE, "0'/0/0", {
          ...MOCK_CONFIG,
          paymasterUrl: PAYMASTER_URL,
          paymasterTokenAddress: PAYMASTER_TOKEN_ADDRESS,
          safeOptions: { owners: [ACCOUNT.address], threshold: 1 }
        })
      })

      afterEach(() => {
        erc20Account.dispose()
      })

      test('should return the token maximum signed into the operation', async () => {
        const EXPECTED_FEE = 2764597n

        erc20Account._coordinator = createMockCoordinator({
          getProposal: jest.fn().mockResolvedValue({
            confirmations: [{ owner: ACCOUNT.address }],
            userOperation: DUMMY_TOKEN_USER_OPERATION,
            preparedSignature: '0xpreparedsignature'
          })
        })
        erc20Account._getProposalId = jest.fn().mockReturnValue(MOCK_SAFE_OP_HASH)
        erc20Account._getProposalTypedData = jest.fn().mockReturnValue(MOCK_SAFE_OP_TYPED_DATA)
        erc20Account._getBundler = jest.fn().mockReturnValue(createMockBundler())
        erc20Account._provider = { request: jest.fn().mockResolvedValue(DUMMY_GET_TOKENS_RESULT) }
        erc20Account._threshold = 1

        const result = await erc20Account.executeProposal(MOCK_SAFE_OP_HASH)

        expect(result).toEqual({ hash: MOCK_USER_OP_HASH, fee: EXPECTED_FEE })
      })
    })

    describe('with a transactionMaxFee', () => {
      const NATIVE_FEE = 250000000000000n
      const TOKEN_FEE = 2764597n
      const TOKEN_CONFIG = { paymasterUrl: PAYMASTER_URL, paymasterTokenAddress: PAYMASTER_TOKEN_ADDRESS }

      let bundler

      const createExecutingAccount = (config, userOperation) => {
        const executingAccount = new WalletAccountMultisigSafe(SEED_PHRASE, "0'/0/0", {
          ...MOCK_CONFIG,
          ...config,
          safeOptions: { owners: [ACCOUNT.address], threshold: 1 }
        })
        bundler = createMockBundler()
        executingAccount._coordinator = createMockCoordinator({
          getProposal: jest.fn().mockResolvedValue({
            confirmations: [{ owner: ACCOUNT.address }],
            userOperation,
            preparedSignature: '0xpreparedsignature'
          })
        })
        executingAccount._getProposalId = jest.fn().mockReturnValue(MOCK_SAFE_OP_HASH)
        executingAccount._getProposalTypedData = jest.fn().mockReturnValue(MOCK_SAFE_OP_TYPED_DATA)
        executingAccount._getBundler = jest.fn().mockReturnValue(bundler)
        executingAccount._provider = { request: jest.fn().mockResolvedValue(DUMMY_GET_TOKENS_RESULT) }
        executingAccount._threshold = 1
        return executingAccount
      }

      test('should throw and not broadcast when the fee of a native-coins proposal exceeds transactionMaxFee', async () => {
        const executingAccount = createExecutingAccount({ transactionMaxFee: NATIVE_FEE - 1n }, DUMMY_USER_OPERATION)

        const promise = executingAccount.executeProposal(MOCK_SAFE_OP_HASH)

        await expect(promise).rejects.toThrow(MaximumFeeExceededError)
        await expect(promise).rejects.toThrow("The fee of the proposal exceeds the configured 'transactionMaxFee' option.")
        expect(bundler.sendUserOperation).not.toHaveBeenCalled()
        executingAccount.dispose()
      })

      test('should execute a native-coins proposal whose fee equals transactionMaxFee', async () => {
        const executingAccount = createExecutingAccount({ transactionMaxFee: NATIVE_FEE }, DUMMY_USER_OPERATION)

        const result = await executingAccount.executeProposal(MOCK_SAFE_OP_HASH)

        expect(result).toEqual({ hash: MOCK_USER_OP_HASH, fee: NATIVE_FEE })
        expect(bundler.sendUserOperation).toHaveBeenCalledTimes(1)
        executingAccount.dispose()
      })

      test('should throw and not broadcast when the token fee of a proposal exceeds transactionMaxFee', async () => {
        const executingAccount = createExecutingAccount({ ...TOKEN_CONFIG, transactionMaxFee: TOKEN_FEE - 1n }, DUMMY_TOKEN_USER_OPERATION)

        const promise = executingAccount.executeProposal(MOCK_SAFE_OP_HASH)

        await expect(promise).rejects.toThrow(MaximumFeeExceededError)
        await expect(promise).rejects.toThrow("The fee of the proposal exceeds the configured 'transactionMaxFee' option.")
        expect(bundler.sendUserOperation).not.toHaveBeenCalled()
        executingAccount.dispose()
      })

      test('should execute a proposal whose token fee equals transactionMaxFee', async () => {
        const executingAccount = createExecutingAccount({ ...TOKEN_CONFIG, transactionMaxFee: TOKEN_FEE }, DUMMY_TOKEN_USER_OPERATION)

        const result = await executingAccount.executeProposal(MOCK_SAFE_OP_HASH)

        expect(result).toEqual({ hash: MOCK_USER_OP_HASH, fee: TOKEN_FEE })
        expect(bundler.sendUserOperation).toHaveBeenCalledTimes(1)
        executingAccount.dispose()
      })

      test('should refuse a proposal paid with a paymaster token when the account pays with native coins', async () => {
        const executingAccount = createExecutingAccount({ paymasterUrl: PAYMASTER_URL, useNativeCoins: true, transactionMaxFee: NATIVE_FEE }, DUMMY_TOKEN_USER_OPERATION)

        const promise = executingAccount.executeProposal(MOCK_SAFE_OP_HASH)

        await expect(promise).rejects.toThrow(ValueError)
        await expect(promise).rejects.toThrow("The proposal pays its fee in another payment mode or token than the account, so its fee cannot be checked against 'transactionMaxFee'.")
        expect(bundler.sendUserOperation).not.toHaveBeenCalled()
        executingAccount.dispose()
      })

      test('should refuse a proposal paid with native coins when the account pays with a paymaster token', async () => {
        const executingAccount = createExecutingAccount({ ...TOKEN_CONFIG, transactionMaxFee: NATIVE_FEE }, DUMMY_USER_OPERATION)

        const promise = executingAccount.executeProposal(MOCK_SAFE_OP_HASH)

        await expect(promise).rejects.toThrow(ValueError)
        await expect(promise).rejects.toThrow("The proposal pays its fee in another payment mode or token than the account, so its fee cannot be checked against 'transactionMaxFee'.")
        expect(bundler.sendUserOperation).not.toHaveBeenCalled()
        executingAccount.dispose()
      })

      test('should refuse a proposal paid with another paymaster token than the account', async () => {
        const OTHER_TOKEN_ADDRESS = '0x9999999999999999999999999999999999999999'
        const executingAccount = createExecutingAccount({ ...TOKEN_CONFIG, paymasterTokenAddress: OTHER_TOKEN_ADDRESS, transactionMaxFee: TOKEN_FEE }, DUMMY_TOKEN_USER_OPERATION)

        const promise = executingAccount.executeProposal(MOCK_SAFE_OP_HASH)

        await expect(promise).rejects.toThrow(ValueError)
        await expect(promise).rejects.toThrow("The proposal pays its fee in another payment mode or token than the account, so its fee cannot be checked against 'transactionMaxFee'.")
        expect(bundler.sendUserOperation).not.toHaveBeenCalled()
        executingAccount.dispose()
      })

      test('should execute a sponsored proposal when the account sets transactionMaxFee', async () => {
        const DUMMY_SPONSORED_USER_OPERATION = JSON.parse(readFileSync(new URL('./fixtures/candide-sponsored-sepolia.json', import.meta.url), 'utf8')).userOperation
        const executingAccount = createExecutingAccount({ ...TOKEN_CONFIG, transactionMaxFee: 1n }, DUMMY_SPONSORED_USER_OPERATION)

        const result = await executingAccount.executeProposal(MOCK_SAFE_OP_HASH)

        expect(result).toEqual({ hash: MOCK_USER_OP_HASH, fee: 0n })
        expect(bundler.sendUserOperation).toHaveBeenCalledTimes(1)
        executingAccount.dispose()
      })

      test('should not check transactionMaxFee when the account is sponsored', async () => {
        const executingAccount = createExecutingAccount({ isSponsored: true, paymasterUrl: PAYMASTER_URL, transactionMaxFee: 1n }, DUMMY_USER_OPERATION)

        const result = await executingAccount.executeProposal(MOCK_SAFE_OP_HASH)

        expect(result).toEqual({ hash: MOCK_USER_OP_HASH, fee: NATIVE_FEE })
        expect(bundler.sendUserOperation).toHaveBeenCalledTimes(1)
        executingAccount.dispose()
      })
    })

    test('should call sendUserOperation on the bundler', async () => {
      const mockBundler = createMockBundler()
      account._coordinator = createMockCoordinator()
      account._getProposalId = jest.fn().mockReturnValue(MOCK_SAFE_OP_HASH)
      account._getProposalTypedData = jest.fn().mockReturnValue(MOCK_SAFE_OP_TYPED_DATA)
      account._getBundler = jest.fn().mockReturnValue(mockBundler)
      account._threshold = 1

      await account.executeProposal(MOCK_SAFE_OP_HASH)

      expect(mockBundler.sendUserOperation).toHaveBeenCalled()
    })

    test('should throw if not enough confirmations', async () => {
      account._coordinator = createMockCoordinator({
        getProposal: jest.fn().mockResolvedValue({
          confirmations: [{ owner: ACCOUNT.address }],
          userOperation: { nonce: '0' }
        })
      })
      account._threshold = 2

      await expect(account.executeProposal(MOCK_SAFE_OP_HASH))
        .rejects.toThrow('Not enough confirmations')
    })

    test('should throw and not broadcast when the returned proposal does not hash to the requested id', async () => {
      const mockBundler = createMockBundler()
      account._coordinator = createMockCoordinator()
      account._getBundler = jest.fn().mockReturnValue(mockBundler)
      account._getProposalId = jest.fn().mockReturnValue(MOCK_USER_OP_HASH)
      account._threshold = 1

      await expect(account.executeProposal(MOCK_SAFE_OP_HASH))
        .rejects.toThrow(`Proposal returned by the coordinator does not hash to the requested id: ${MOCK_SAFE_OP_HASH}`)
      expect(mockBundler.sendUserOperation).not.toHaveBeenCalled()
    })
  })

  describe('deploy', () => {
    test('should return hash and fee on successful deployment', async () => {
      const sendTransaction = jest.fn().mockResolvedValue({ hash: MOCK_TX_HASH, fee: 210000n })
      account.isDeployed = jest.fn().mockResolvedValue(false)
      account._buildDeploymentTransaction = jest.fn().mockReturnValue({
        to: '0xDeployFactory',
        value: 0n,
        data: '0xdeploydata'
      })
      account._signerAccount = {
        ...account._signerAccount,
        sendTransaction,
        dispose: jest.fn()
      }

      const result = await account.deploy()

      expect(result.hash).toBe(MOCK_TX_HASH)
      expect(result.fee).toBe(210000n)
      expect(sendTransaction).toHaveBeenCalledWith({
        to: '0xDeployFactory',
        value: 0n,
        data: '0xdeploydata'
      })
    })

    test('should throw if the owner account is not connected to a provider', async () => {
      const ownerAccount = new WalletAccountEvm(SEED_PHRASE, "0'/0/0")
      const externalAccount = new WalletAccountMultisigSafe(ownerAccount, {
        ...MOCK_CONFIG,
        safeOptions: {
          owners: [ACCOUNT.address],
          threshold: 1
        }
      })
      externalAccount.isDeployed = jest.fn().mockResolvedValue(false)

      await expect(externalAccount.deploy())
        .rejects.toThrow('The wallet must be connected to a provider to send transactions.')

      externalAccount.dispose()
      ownerAccount.dispose()
    })

    test('should throw if Safe is already deployed', async () => {
      account.isDeployed = jest.fn().mockResolvedValue(true)

      await expect(account.deploy())
        .rejects.toThrow('Safe is already deployed')
    })

    test('should not apply the Safe max fees to the deployment transaction', async () => {
      const tokenAccount = new WalletAccountMultisigSafe(SEED_PHRASE, "0'/0/0", {
        ...MOCK_CONFIG,
        provider: new DummyProvider(),
        paymasterUrl: 'https://paymaster.dummy-network.example/rpc?apikey=dummy-key',
        paymasterTokenAddress: '0x1234567890abcdef1234567890abcdef12345678',
        transferMaxFee: 1_000_000n,
        transactionMaxFee: 1_000_000n,
        safeOptions: {
          owners: [ACCOUNT.address],
          threshold: 1
        }
      })

      const result = await tokenAccount.deploy()

      expect(result).toEqual({ hash: DUMMY_TX_HASH_DEPLOYMENT, fee: 900_000_000_000_000n })
      tokenAccount.dispose()
    })
  })

  describe('propose', () => {
    test('should return MultisigTransactionResult and auto-execute when threshold met', async () => {
      account.quoteSendTransaction = jest.fn().mockResolvedValue({ fee: MOCK_FEE })
      account._createSafeOperation = jest.fn().mockResolvedValue({ userOp: {}, smartAccount: createMockSmartAccount(), chainId: 11155111n })
      account._getProposalId = jest.fn().mockReturnValue(MOCK_SAFE_OP_HASH)
      account._getProposalTypedData = jest.fn().mockReturnValue(MOCK_SAFE_OP_TYPED_DATA)
      account._coordinator = createMockCoordinator()
      account._getBundler = jest.fn().mockReturnValue(createMockBundler())
      account._safeAddress = MOCK_SAFE_ADDRESS
      account._threshold = 1
      account.validateSignerIsOwner = jest.fn().mockResolvedValue(undefined)

      const tx = { to: ACCOUNT_2.address, value: '1000', data: '0x' }
      const result = await account.propose(tx, { autoExecute: true })

      expect(result.proposalId).toBe(MOCK_SAFE_OP_HASH)
      expect(result.confirmations).toBe(1)
      expect(result.threshold).toBe(1)
      expect(result.status).toBe('executed')
      expect(result.transaction.hash).toBe(MOCK_USER_OP_HASH)
    })

    test('should price the auto-executed operation with the paymaster override passed to propose', async () => {
      account.quoteSendTransaction = jest.fn().mockResolvedValue({ fee: MOCK_FEE })
      account._createSafeOperation = jest.fn().mockResolvedValue({ userOp: {}, smartAccount: createMockSmartAccount(), chainId: 11155111n })
      account._getProposalId = jest.fn().mockReturnValue(MOCK_SAFE_OP_HASH)
      account._getProposalTypedData = jest.fn().mockReturnValue(MOCK_SAFE_OP_TYPED_DATA)
      account._coordinator = createMockCoordinator({
        getProposal: jest.fn().mockResolvedValue({
          confirmations: [{ owner: ACCOUNT.address }],
          userOperation: { ...DUMMY_USER_OPERATION, paymasterAndData: '0x' + 'ab'.repeat(40) },
          preparedSignature: '0xpreparedsignature'
        })
      })
      account._getBundler = jest.fn().mockReturnValue(createMockBundler())
      account._safeAddress = MOCK_SAFE_ADDRESS
      account._threshold = 1
      account.validateSignerIsOwner = jest.fn().mockResolvedValue(undefined)

      const tx = { to: ACCOUNT_2.address, value: '1000', data: '0x' }
      const result = await account.propose(tx, { autoExecute: true, paymasterUrl: 'https://paymaster.dummy-network.example/rpc?apikey=sponsor-key', isSponsored: true })

      expect(result.status).toBe('executed')
      expect(result.transaction).toEqual({ hash: MOCK_USER_OP_HASH, fee: 0n })
    })

    test('should not auto-execute when threshold not met', async () => {
      account.quoteSendTransaction = jest.fn().mockResolvedValue({ fee: MOCK_FEE })
      account._createSafeOperation = jest.fn().mockResolvedValue({ userOp: {}, smartAccount: createMockSmartAccount(), chainId: 11155111n })
      account._getProposalId = jest.fn().mockReturnValue(MOCK_SAFE_OP_HASH)
      account._getProposalTypedData = jest.fn().mockReturnValue(MOCK_SAFE_OP_TYPED_DATA)
      account._coordinator = createMockCoordinator({
        getProposal: jest.fn().mockResolvedValue({
          confirmations: [{ owner: ACCOUNT.address }],
          userOperation: { nonce: '0' },
          preparedSignature: '0xsignature'
        })
      })
      account._safeAddress = MOCK_SAFE_ADDRESS
      account._threshold = 2
      account.validateSignerIsOwner = jest.fn().mockResolvedValue(undefined)

      const tx = { to: ACCOUNT_2.address, value: '1000', data: '0x' }
      const result = await account.propose(tx)

      expect(result.status).toBe('pending')
      expect(result.proposalId).toBe(MOCK_SAFE_OP_HASH)
    })

    test('should quote a zero fee in sponsored mode', async () => {
      const sponsoredAccount = new WalletAccountMultisigSafe(SEED_PHRASE, "0'/0/0", {
        ...MOCK_CONFIG,
        paymasterUrl: 'https://paymaster.dummy-network.example/rpc?apikey=sponsor-key',
        isSponsored: true,
        safeOptions: {
          owners: [ACCOUNT.address],
          threshold: 1
        }
      })
      sponsoredAccount._createSafeOperation = jest.fn().mockResolvedValue({ userOp: {}, smartAccount: createMockSmartAccount(), chainId: 11155111n })
      sponsoredAccount._getProposalId = jest.fn().mockReturnValue(MOCK_SAFE_OP_HASH)
      sponsoredAccount._getProposalTypedData = jest.fn().mockReturnValue(MOCK_SAFE_OP_TYPED_DATA)
      sponsoredAccount._coordinator = createMockCoordinator()
      sponsoredAccount._getBundler = jest.fn().mockReturnValue(createMockBundler())
      sponsoredAccount._safeAddress = MOCK_SAFE_ADDRESS
      sponsoredAccount._threshold = 1
      sponsoredAccount.validateSignerIsOwner = jest.fn().mockResolvedValue(undefined)

      const tx = { to: ACCOUNT_2.address, value: '1000', data: '0x' }
      const { fee } = await sponsoredAccount.quoteSendTransaction(tx)

      expect(fee).toBe(0n)

      sponsoredAccount.dispose()
    })

    describe('with a paymaster', () => {
      const PAYMASTER_ADDRESS = '0x000000000041F3aFe8892B48D88b6862efe0ec8d'
      const WRONG_PAYMASTER = '0x1111111111111111111111111111111111111111'
      const PAYMASTER_DATA = 'ab'.repeat(52)
      const PAYMASTER_TOKEN_ADDRESS = '0x1234567890abcdef1234567890abcdef12345678'
      const TRANSACTION = { to: ACCOUNT_2.address, value: '1000', data: '0x' }
      const DUMMY_USER_OPERATION = {
        sender: MOCK_SAFE_ADDRESS,
        nonce: 0n,
        initCode: '0x',
        callData: '0x',
        callGasLimit: 100_000n,
        verificationGasLimit: 200_000n,
        preVerificationGas: 50_000n,
        maxFeePerGas: 1_000_000_000n,
        maxPriorityFeePerGas: 1_000_000_000n,
        paymasterAndData: '0x',
        signature: '0x'
      }

      let paymasterAccount
      let coordinator

      const createPaymasterAccount = (config) => {
        paymasterAccount = new WalletAccountMultisigSafe(SEED_PHRASE, "0'/0/0", {
          ...MOCK_CONFIG,
          paymasterUrl: 'https://paymaster.dummy-network.example/rpc?apikey=dummy-key',
          ...config,
          safeOptions: { owners: [ACCOUNT.address], threshold: 1 }
        })
        coordinator = createMockCoordinator()
        paymasterAccount._coordinator = coordinator
        paymasterAccount._threshold = 1
        paymasterAccount.validateSignerIsOwner = jest.fn().mockResolvedValue(undefined)
        paymasterAccount._getSmartAccount = jest.fn().mockResolvedValue({
          createUserOperation: jest.fn().mockResolvedValue({ ...DUMMY_USER_OPERATION })
        })
        paymasterAccount._getExpectedSigners = jest.fn().mockResolvedValue([ACCOUNT.address])
        return paymasterAccount
      }

      const mockPaymasterResult = (userOperation) =>
        jest.spyOn(Erc7677Paymaster.prototype, 'createPaymasterUserOperation').mockResolvedValue({ userOperation })

      afterEach(() => {
        jest.restoreAllMocks()
        paymasterAccount.dispose()
      })

      test('should not submit a proposal whose paymaster differs from the configured paymasterAddress', async () => {
        mockPaymasterResult({ ...DUMMY_USER_OPERATION, paymasterAndData: WRONG_PAYMASTER + PAYMASTER_DATA })
        const erc20Account = createPaymasterAccount({ paymasterAddress: PAYMASTER_ADDRESS, paymasterTokenAddress: PAYMASTER_TOKEN_ADDRESS })

        const promise = erc20Account.propose(TRANSACTION)

        await expect(promise).rejects.toThrow(ConfigurationError)
        await expect(promise).rejects.toThrow(`paymasterAddress mismatch: configured ${PAYMASTER_ADDRESS} but the paymaster RPC returned ${WRONG_PAYMASTER}. ` +
          'The generated ERC-20 approval would target an unexpected paymaster.')
        expect(coordinator.submitProposal).not.toHaveBeenCalled()
      })

      test('should not submit a proposal whose ERC-20 approval was quoted for a paymaster other than the returned one', async () => {
        jest.spyOn(Erc7677Paymaster.prototype, 'createPaymasterUserOperation').mockRejectedValue(
          new AbstractionKitError('PAYMASTER_ERROR', 'token paymaster mismatch', {
            context: { approveSpender: WRONG_PAYMASTER, finalPaymaster: PAYMASTER_ADDRESS }
          })
        )
        const erc20Account = createPaymasterAccount({ paymasterAddress: PAYMASTER_ADDRESS, paymasterTokenAddress: PAYMASTER_TOKEN_ADDRESS })

        const promise = erc20Account.propose(TRANSACTION)

        await expect(promise).rejects.toThrow(ConfigurationError)
        await expect(promise).rejects.toThrow(`paymasterAddress mismatch: the paymaster RPC quoted ${WRONG_PAYMASTER} for the ERC-20 approval but returned ${PAYMASTER_ADDRESS}.`)
        expect(coordinator.submitProposal).not.toHaveBeenCalled()
      })

      test('should not submit a proposal whose paymaster is not a known token paymaster when no paymasterAddress is configured', async () => {
        mockPaymasterResult({ ...DUMMY_USER_OPERATION, paymasterAndData: WRONG_PAYMASTER + PAYMASTER_DATA })
        const erc20Account = createPaymasterAccount({ paymasterTokenAddress: PAYMASTER_TOKEN_ADDRESS })

        const promise = erc20Account.propose(TRANSACTION)

        await expect(promise).rejects.toThrow(ConfigurationError)
        await expect(promise).rejects.toThrow(`The paymaster RPC returned ${WRONG_PAYMASTER}, which is not a known token paymaster. Set the 'paymasterAddress' option for a custom deployment.`)
        expect(coordinator.submitProposal).not.toHaveBeenCalled()
      })

      test('should submit the operation returned by the paymaster RPC when it uses the configured paymaster', async () => {
        mockPaymasterResult({ ...DUMMY_USER_OPERATION, paymasterAndData: PAYMASTER_ADDRESS + PAYMASTER_DATA })
        const erc20Account = createPaymasterAccount({ paymasterAddress: PAYMASTER_ADDRESS, paymasterTokenAddress: PAYMASTER_TOKEN_ADDRESS })

        const result = await erc20Account.propose(TRANSACTION)

        expect(result.status).toBe('pending')
        expect(coordinator.submitProposal).toHaveBeenCalledTimes(1)
        expect(coordinator.submitProposal.mock.calls[0][1].userOperation.paymasterAndData).toBe(PAYMASTER_ADDRESS + PAYMASTER_DATA)
        expect(coordinator.submitProposal.mock.calls[0][1].userOperation.signature).toBe('0x9597ca5248ff4f8f5e14636c253ec1d1456e79a4ce04d13d13939232208c69ef6b34e9ec53bb74c1e96eed955fb47eff58380a31ee127124295023a456f271cd1c')
      })

      test('should leave the approval of a proposal to the token paymaster default', async () => {
        const createPaymasterUserOperation = mockPaymasterResult({ ...DUMMY_USER_OPERATION, paymasterAndData: PAYMASTER_ADDRESS + PAYMASTER_DATA })
        const erc20Account = createPaymasterAccount({ paymasterAddress: PAYMASTER_ADDRESS, paymasterTokenAddress: PAYMASTER_TOKEN_ADDRESS, transferMaxFee: 1_000_000n })

        await erc20Account.propose(TRANSACTION)

        expect(createPaymasterUserOperation).toHaveBeenCalledWith(
          await erc20Account._getSmartAccount.mock.results[0].value,
          { ...DUMMY_USER_OPERATION },
          MOCK_CONFIG.bundlerUrl,
          { token: PAYMASTER_TOKEN_ADDRESS },
          { entrypoint: ENTRYPOINT_V6 }
        )
      })

      test('should rethrow the paymaster final-cost error of a proposal', async () => {
        const paymasterError = new AbstractionKitError(
          'PAYMASTER_ERROR',
          'the token paymaster approval (800000) is below the token cost of the finished UserOperation (900000).',
          { context: { approveAmount: '800000', tokenCost: '900000', quotedTokenCost: '400000' } }
        )
        jest.spyOn(Erc7677Paymaster.prototype, 'createPaymasterUserOperation').mockRejectedValue(paymasterError)
        const erc20Account = createPaymasterAccount({ paymasterAddress: PAYMASTER_ADDRESS, paymasterTokenAddress: PAYMASTER_TOKEN_ADDRESS, transferMaxFee: 1_000_000n })

        await expect(erc20Account.propose(TRANSACTION)).rejects.toBe(paymasterError)
        expect(coordinator.submitProposal).not.toHaveBeenCalled()
      })

      test('should approve transferMaxFee to the token paymaster when proposing a transfer', async () => {
        const createPaymasterUserOperation = mockPaymasterResult({ ...DUMMY_USER_OPERATION, paymasterAndData: PAYMASTER_ADDRESS + PAYMASTER_DATA })
        const erc20Account = createPaymasterAccount({ paymasterAddress: PAYMASTER_ADDRESS, paymasterTokenAddress: PAYMASTER_TOKEN_ADDRESS, transferMaxFee: 1_000_000n })
        erc20Account._getExecutionCost = jest.fn().mockResolvedValue({ fee: 1_000_000n, token: PAYMASTER_TOKEN_ADDRESS })

        await erc20Account.proposeTransfer({ token: PAYMASTER_TOKEN_ADDRESS, recipient: ACCOUNT_2.address, amount: 1000n })

        expect(createPaymasterUserOperation).toHaveBeenCalledWith(
          await erc20Account._getSmartAccount.mock.results[0].value,
          { ...DUMMY_USER_OPERATION },
          MOCK_CONFIG.bundlerUrl,
          { token: PAYMASTER_TOKEN_ADDRESS },
          { entrypoint: ENTRYPOINT_V6, approveAmount: 1_000_000n }
        )
        expect(coordinator.submitProposal).toHaveBeenCalledTimes(1)
      })

      test('should not set a paymaster approval for a sponsored operation', async () => {
        const createPaymasterUserOperation = mockPaymasterResult({ ...DUMMY_USER_OPERATION, paymasterAndData: PAYMASTER_ADDRESS + PAYMASTER_DATA })
        const sponsoredAccount = createPaymasterAccount({ isSponsored: true, sponsorshipPolicyId: 'dummy-policy' })

        await sponsoredAccount.propose(TRANSACTION)

        expect(createPaymasterUserOperation).toHaveBeenCalledWith(
          await sponsoredAccount._getSmartAccount.mock.results[0].value,
          { ...DUMMY_USER_OPERATION },
          MOCK_CONFIG.bundlerUrl,
          { sponsorshipPolicyId: 'dummy-policy' },
          { entrypoint: ENTRYPOINT_V6 }
        )
      })

      test('should not check the paymaster address of a sponsored operation', async () => {
        mockPaymasterResult({ ...DUMMY_USER_OPERATION, paymasterAndData: WRONG_PAYMASTER + PAYMASTER_DATA })
        const sponsoredAccount = createPaymasterAccount({ isSponsored: true })

        const result = await sponsoredAccount.propose(TRANSACTION)

        expect(result.status).toBe('pending')
        expect(coordinator.submitProposal.mock.calls[0][1].userOperation.paymasterAndData).toBe(WRONG_PAYMASTER + PAYMASTER_DATA)
      })
    })
  })

  describe('proposeTransfer', () => {
    test('should return MultisigTransactionResult', async () => {
      account._createSafeOperation = jest.fn().mockResolvedValue({ userOp: {}, smartAccount: createMockSmartAccount(), chainId: 11155111n })
      account._getProposalId = jest.fn().mockReturnValue(MOCK_SAFE_OP_HASH)
      account._getProposalTypedData = jest.fn().mockReturnValue(MOCK_SAFE_OP_TYPED_DATA)
      account._coordinator = createMockCoordinator()
      account._getBundler = jest.fn().mockReturnValue(createMockBundler())
      account._safeAddress = MOCK_SAFE_ADDRESS
      account._threshold = 1
      account.validateSignerIsOwner = jest.fn().mockResolvedValue(undefined)

      const transferOptions = {
        token: '0x956962C34687A954e611A83619ABaA37Ce6bC78A',
        recipient: ACCOUNT_2.address,
        amount: 1000n
      }
      const result = await account.proposeTransfer(transferOptions, { autoExecute: true })

      expect(result.proposalId).toBe(MOCK_SAFE_OP_HASH)
      expect(result.status).toBe('executed')
    })

    describe('with a max fee', () => {
      const TRANSFER_OPTIONS = {
        token: '0x956962C34687A954e611A83619ABaA37Ce6bC78A',
        recipient: ACCOUNT_2.address,
        amount: 1000n
      }

      const PAYMASTER_TOKEN_ADDRESS = '0x1234567890abcdef1234567890abcdef12345678'

      let coordinator

      const createErc20Account = (config) => {
        const erc20Account = new WalletAccountMultisigSafe(SEED_PHRASE, "0'/0/0", {
          ...MOCK_CONFIG,
          paymasterUrl: 'https://paymaster.dummy-network.example/rpc?apikey=dummy-key',
          paymasterTokenAddress: PAYMASTER_TOKEN_ADDRESS,
          ...config,
          safeOptions: {
            owners: [ACCOUNT.address],
            threshold: 1
          }
        })
        coordinator = createMockCoordinator()
        erc20Account._createSafeOperation = jest.fn().mockResolvedValue({ userOp: {}, smartAccount: createMockSmartAccount(), chainId: 11155111n })
        erc20Account._getExecutionCost = jest.fn().mockResolvedValue({ fee: MOCK_FEE, token: config.useNativeCoins ? undefined : PAYMASTER_TOKEN_ADDRESS })
        erc20Account._getProposalId = jest.fn().mockReturnValue(MOCK_SAFE_OP_HASH)
        erc20Account._getProposalTypedData = jest.fn().mockReturnValue(MOCK_SAFE_OP_TYPED_DATA)
        erc20Account._signTypedData = jest.fn().mockResolvedValue('0xsignature')
        erc20Account._coordinator = coordinator
        erc20Account._safeAddress = MOCK_SAFE_ADDRESS
        erc20Account._threshold = 1
        erc20Account.validateSignerIsOwner = jest.fn().mockResolvedValue(undefined)
        return erc20Account
      }

      test('should throw before signing when the fee of the operation exceeds transferMaxFee', async () => {
        const erc20Account = createErc20Account({ transferMaxFee: MOCK_FEE - 1n })

        const promise = erc20Account.proposeTransfer(TRANSFER_OPTIONS)

        await expect(promise).rejects.toThrow(ValueError)
        await expect(promise).rejects.toThrow("The estimated fee exceeds the configured 'transferMaxFee' option.")

        expect(erc20Account._createSafeOperation).toHaveBeenCalledWith(await WalletAccountEvm._getTransferTransaction(TRANSFER_OPTIONS), {}, MOCK_FEE - 1n)
        expect(erc20Account._getExecutionCost).toHaveBeenCalledWith({}, { ...erc20Account._config })
        expect(erc20Account._signTypedData).not.toHaveBeenCalled()
        expect(coordinator.submitProposal).not.toHaveBeenCalled()
        erc20Account.dispose()
      })

      test('should propose when the fee of the operation equals transferMaxFee', async () => {
        const erc20Account = createErc20Account({ transferMaxFee: MOCK_FEE })

        const result = await erc20Account.proposeTransfer(TRANSFER_OPTIONS)

        expect(result).toEqual({ proposalId: MOCK_SAFE_OP_HASH, confirmations: 1, threshold: 1, status: 'pending' })
        expect(erc20Account._createSafeOperation).toHaveBeenCalledTimes(1)
        expect(erc20Account._createSafeOperation).toHaveBeenCalledWith(await WalletAccountEvm._getTransferTransaction(TRANSFER_OPTIONS), {}, MOCK_FEE)
        expect(coordinator.submitProposal).toHaveBeenCalledTimes(1)
        erc20Account.dispose()
      })

      test('should throw before signing when a transfer pays its fee in native coins instead of the paymaster token', async () => {
        const erc20Account = createErc20Account({ transferMaxFee: MOCK_FEE })
        erc20Account._getExecutionCost = jest.fn().mockResolvedValue({ fee: MOCK_FEE, token: undefined })

        const promise = erc20Account.proposeTransfer(TRANSFER_OPTIONS)

        await expect(promise).rejects.toThrow(ValueError)
        await expect(promise).rejects.toThrow("The operation pays its fee in another payment mode or token than configured, so its fee cannot be checked against 'transferMaxFee'.")

        expect(erc20Account._getExecutionCost).toHaveBeenCalledWith({}, { ...erc20Account._config })
        expect(erc20Account._signTypedData).not.toHaveBeenCalled()
        expect(coordinator.submitProposal).not.toHaveBeenCalled()
        erc20Account.dispose()
      })

      test('should throw when the token cost exceeds the transferMaxFee approved to the paymaster', async () => {
        const erc20Account = createErc20Account({ transferMaxFee: 400_000n })
        erc20Account._createSafeOperation = jest.fn().mockRejectedValue(new AbstractionKitError(
          'PAYMASTER_ERROR',
          'overrides.approveAmount (400000) is below the token cost of the UserOperation (500000). The approval would not cover the fee.',
          { context: { approveAmount: '400000', tokenCost: '500000' } }
        ))

        const promise = erc20Account.proposeTransfer(TRANSFER_OPTIONS)

        await expect(promise).rejects.toThrow(ValueError)
        await expect(promise).rejects.toThrow("The estimated fee exceeds the configured 'transferMaxFee' option.")

        expect(coordinator.submitProposal).not.toHaveBeenCalled()
        erc20Account.dispose()
      })

      test('should throw when the paymaster raises the token cost above the transferMaxFee approved to it', async () => {
        const erc20Account = createErc20Account({ transferMaxFee: 400_000n })
        const paymasterError = new AbstractionKitError(
          'PAYMASTER_ERROR',
          'the token paymaster approval (400000) is below the token cost of the finished UserOperation (450000).',
          { context: { approveAmount: '400000', tokenCost: '450000', quotedTokenCost: '390000' } }
        )
        erc20Account._createSafeOperation = jest.fn().mockRejectedValue(paymasterError)

        const promise = erc20Account.proposeTransfer(TRANSFER_OPTIONS)

        await expect(promise).rejects.toThrow(ValueError)
        await expect(promise).rejects.toThrow("The estimated fee exceeds the configured 'transferMaxFee' option.")
        await expect(promise).rejects.toHaveProperty('cause', paymasterError)
        expect(coordinator.submitProposal).not.toHaveBeenCalled()
        erc20Account.dispose()
      })

      test('should rethrow the paymaster final-cost error when no transferMaxFee is set', async () => {
        const erc20Account = createErc20Account({})
        const paymasterError = new AbstractionKitError(
          'PAYMASTER_ERROR',
          'the token paymaster approval (800000) is below the token cost of the finished UserOperation (900000).',
          { context: { approveAmount: '800000', tokenCost: '900000', quotedTokenCost: '400000' } }
        )
        erc20Account._createSafeOperation = jest.fn().mockRejectedValue(paymasterError)

        await expect(erc20Account.proposeTransfer(TRANSFER_OPTIONS)).rejects.toBe(paymasterError)
        expect(erc20Account._createSafeOperation).toHaveBeenCalledWith(await WalletAccountEvm._getTransferTransaction(TRANSFER_OPTIONS), {}, undefined)
        expect(coordinator.submitProposal).not.toHaveBeenCalled()
        erc20Account.dispose()
      })

      test('should throw when the paymaster reports that the Safe cannot repay it', async () => {
        const erc20Account = createErc20Account({ transferMaxFee: MOCK_FEE })
        const bundlerError = new AbstractionKitError('BUNDLER_ERROR', 'AA50: paymaster postOp reverted')
        erc20Account._createSafeOperation = jest.fn().mockRejectedValue(bundlerError)

        const promise = erc20Account.proposeTransfer(TRANSFER_OPTIONS)

        await expect(promise).rejects.toThrow('Simulation failed: not enough funds in the Safe to repay the paymaster.')
        await expect(promise).rejects.toHaveProperty('cause', bundlerError)
        erc20Account.dispose()
      })

      test('should rethrow a paymaster error that does not concern the approval', async () => {
        const erc20Account = createErc20Account({ transferMaxFee: MOCK_FEE })
        const paymasterError = new AbstractionKitError('PAYMASTER_ERROR', 'overrides.approveAmount must be a bigint between 0 and 2^256 - 1, got 1', { context: { approveAmount: '1' } })
        erc20Account._createSafeOperation = jest.fn().mockRejectedValue(paymasterError)

        await expect(erc20Account.proposeTransfer(TRANSFER_OPTIONS)).rejects.toBe(paymasterError)
        erc20Account.dispose()
      })

      test('should approve a number transferMaxFee as a bigint', async () => {
        const erc20Account = createErc20Account({ transferMaxFee: 1_000_000 })
        erc20Account._getExecutionCost = jest.fn().mockResolvedValue({ fee: 1_000_000n, token: PAYMASTER_TOKEN_ADDRESS })

        await erc20Account.proposeTransfer(TRANSFER_OPTIONS)

        expect(erc20Account._createSafeOperation).toHaveBeenCalledWith(await WalletAccountEvm._getTransferTransaction(TRANSFER_OPTIONS), {}, 1_000_000n)
        erc20Account.dispose()
      })

      test('should check the fee with the per-call paymaster options', async () => {
        const erc20Account = createErc20Account({ transferMaxFee: MOCK_FEE })
        const OPTIONS = { paymasterAddress: '0x000000000041F3aFe8892B48D88b6862efe0ec8d' }

        await erc20Account.proposeTransfer(TRANSFER_OPTIONS, OPTIONS)

        expect(erc20Account._createSafeOperation).toHaveBeenCalledWith(await WalletAccountEvm._getTransferTransaction(TRANSFER_OPTIONS), OPTIONS, MOCK_FEE)
        expect(erc20Account._getExecutionCost).toHaveBeenCalledWith({ signature: '0xsignature' }, { ...erc20Account._config, ...OPTIONS })
        erc20Account.dispose()
      })

      test('should not apply transferMaxFee to a sponsored transfer', async () => {
        const erc20Account = createErc20Account({ transferMaxFee: MOCK_FEE - 1n, isSponsored: true })

        const result = await erc20Account.proposeTransfer(TRANSFER_OPTIONS)

        expect(result.status).toBe('pending')
        expect(erc20Account._createSafeOperation).toHaveBeenCalledWith(await WalletAccountEvm._getTransferTransaction(TRANSFER_OPTIONS), {}, undefined)
        expect(erc20Account._getExecutionCost).not.toHaveBeenCalled()
        erc20Account.dispose()
      })

      test('should throw before signing when the fee of a native-coins transfer exceeds transferMaxFee', async () => {
        const erc20Account = createErc20Account({ transferMaxFee: MOCK_FEE - 1n, useNativeCoins: true })

        const promise = erc20Account.proposeTransfer(TRANSFER_OPTIONS)

        await expect(promise).rejects.toThrow(ValueError)
        await expect(promise).rejects.toThrow("The estimated fee exceeds the configured 'transferMaxFee' option.")

        expect(erc20Account._getExecutionCost).toHaveBeenCalledWith({}, { ...erc20Account._config })
        expect(erc20Account._signTypedData).not.toHaveBeenCalled()
        expect(coordinator.submitProposal).not.toHaveBeenCalled()
        erc20Account.dispose()
      })

      test('should propose a native-coins transfer when its fee equals transferMaxFee', async () => {
        const erc20Account = createErc20Account({ transferMaxFee: MOCK_FEE, useNativeCoins: true })

        const result = await erc20Account.proposeTransfer(TRANSFER_OPTIONS)

        expect(result).toEqual({ proposalId: MOCK_SAFE_OP_HASH, confirmations: 1, threshold: 1, status: 'pending' })
        expect(erc20Account._getExecutionCost).toHaveBeenCalledWith({ signature: '0xsignature' }, { ...erc20Account._config })
        expect(coordinator.submitProposal).toHaveBeenCalledTimes(1)
        erc20Account.dispose()
      })

      test('should not apply transactionMaxFee to proposeTransfer', async () => {
        const erc20Account = createErc20Account({ transactionMaxFee: MOCK_FEE - 1n })

        const result = await erc20Account.proposeTransfer(TRANSFER_OPTIONS)

        expect(result.status).toBe('pending')
        expect(erc20Account._createSafeOperation).toHaveBeenCalledWith(await WalletAccountEvm._getTransferTransaction(TRANSFER_OPTIONS), {}, undefined)
        expect(erc20Account._getExecutionCost).not.toHaveBeenCalled()
        erc20Account.dispose()
      })

      test('should not apply transferMaxFee to propose', async () => {
        const erc20Account = createErc20Account({ transferMaxFee: MOCK_FEE - 1n })
        const TRANSACTION = { to: ACCOUNT_2.address, value: 1000n, data: '0x' }

        const result = await erc20Account.propose(TRANSACTION)

        expect(result.status).toBe('pending')
        expect(erc20Account._createSafeOperation).toHaveBeenCalledWith(TRANSACTION, {}, undefined)
        expect(erc20Account._getExecutionCost).not.toHaveBeenCalled()
        erc20Account.dispose()
      })

      describe('with a transactionMaxFee', () => {
        const TRANSACTION = { to: ACCOUNT_2.address, value: 1000n, data: '0x' }

        test('should throw before signing when the fee of the operation exceeds transactionMaxFee', async () => {
          const erc20Account = createErc20Account({ transactionMaxFee: MOCK_FEE - 1n })

          const promise = erc20Account.propose(TRANSACTION)

          await expect(promise).rejects.toThrow(ValueError)
          await expect(promise).rejects.toThrow("The estimated fee exceeds the configured 'transactionMaxFee' option.")

          expect(erc20Account._createSafeOperation).toHaveBeenCalledWith(TRANSACTION, {}, MOCK_FEE - 1n)
          expect(erc20Account._getExecutionCost).toHaveBeenCalledWith({}, { ...erc20Account._config })
          expect(erc20Account._signTypedData).not.toHaveBeenCalled()
          expect(coordinator.submitProposal).not.toHaveBeenCalled()
          erc20Account.dispose()
        })

        test('should propose and approve transactionMaxFee to the paymaster when the fee equals it', async () => {
          const erc20Account = createErc20Account({ transactionMaxFee: MOCK_FEE })

          const result = await erc20Account.propose(TRANSACTION)

          expect(result).toEqual({ proposalId: MOCK_SAFE_OP_HASH, confirmations: 1, threshold: 1, status: 'pending' })
          expect(erc20Account._createSafeOperation).toHaveBeenCalledWith(TRANSACTION, {}, MOCK_FEE)
          expect(coordinator.submitProposal).toHaveBeenCalledTimes(1)
          erc20Account.dispose()
        })

        test('should throw when the token cost exceeds the transactionMaxFee approved to the paymaster', async () => {
          const erc20Account = createErc20Account({ transactionMaxFee: 400_000n })
          const paymasterError = new AbstractionKitError(
            'PAYMASTER_ERROR',
            'the token paymaster approval (400000) is below the token cost of the finished UserOperation (450000).',
            { context: { approveAmount: '400000', tokenCost: '450000', quotedTokenCost: '390000' } }
          )
          erc20Account._createSafeOperation = jest.fn().mockRejectedValue(paymasterError)

          const promise = erc20Account.propose(TRANSACTION)

          await expect(promise).rejects.toThrow(ValueError)
          await expect(promise).rejects.toThrow("The estimated fee exceeds the configured 'transactionMaxFee' option.")
          await expect(promise).rejects.toHaveProperty('cause', paymasterError)
          expect(coordinator.submitProposal).not.toHaveBeenCalled()
          erc20Account.dispose()
        })

        test('should throw before signing when the fee of a native-coins operation exceeds transactionMaxFee', async () => {
          const erc20Account = createErc20Account({ transactionMaxFee: MOCK_FEE - 1n, useNativeCoins: true })

          const promise = erc20Account.propose(TRANSACTION)

          await expect(promise).rejects.toThrow(ValueError)
          await expect(promise).rejects.toThrow("The estimated fee exceeds the configured 'transactionMaxFee' option.")

          expect(erc20Account._getExecutionCost).toHaveBeenCalledWith({}, { ...erc20Account._config })
          expect(erc20Account._signTypedData).not.toHaveBeenCalled()
          expect(coordinator.submitProposal).not.toHaveBeenCalled()
          erc20Account.dispose()
        })

        test('should check the per-call transactionMaxFee', async () => {
          const erc20Account = createErc20Account({ transactionMaxFee: MOCK_FEE })
          const OPTIONS = { transactionMaxFee: MOCK_FEE - 1n }

          const promise = erc20Account.propose(TRANSACTION, OPTIONS)

          await expect(promise).rejects.toThrow(ValueError)
          await expect(promise).rejects.toThrow("The estimated fee exceeds the configured 'transactionMaxFee' option.")

          expect(erc20Account._createSafeOperation).toHaveBeenCalledWith(TRANSACTION, OPTIONS, MOCK_FEE - 1n)
          expect(coordinator.submitProposal).not.toHaveBeenCalled()
          erc20Account.dispose()
        })

        test('should keep the account transactionMaxFee when the options set it to undefined', async () => {
          const erc20Account = createErc20Account({ transactionMaxFee: MOCK_FEE - 1n })
          const OPTIONS = { transactionMaxFee: undefined }

          const promise = erc20Account.propose(TRANSACTION, OPTIONS)

          await expect(promise).rejects.toThrow(ValueError)
          await expect(promise).rejects.toThrow("The estimated fee exceeds the configured 'transactionMaxFee' option.")
          expect(erc20Account._createSafeOperation).toHaveBeenCalledWith(TRANSACTION, OPTIONS, MOCK_FEE - 1n)
          expect(coordinator.submitProposal).not.toHaveBeenCalled()
          erc20Account.dispose()
        })

        test('should throw before signing when the operation pays its fee in another token than configured', async () => {
          const erc20Account = createErc20Account({ transactionMaxFee: MOCK_FEE })
          erc20Account._getExecutionCost = jest.fn().mockResolvedValue({ fee: MOCK_FEE, token: '0x9999999999999999999999999999999999999999' })

          const promise = erc20Account.propose(TRANSACTION)

          await expect(promise).rejects.toThrow(ValueError)
          await expect(promise).rejects.toThrow("The operation pays its fee in another payment mode or token than configured, so its fee cannot be checked against 'transactionMaxFee'.")

          expect(erc20Account._getExecutionCost).toHaveBeenCalledWith({}, { ...erc20Account._config })
          expect(erc20Account._signTypedData).not.toHaveBeenCalled()
          expect(coordinator.submitProposal).not.toHaveBeenCalled()
          erc20Account.dispose()
        })

        test('should propose when a sponsoring paymaster leaves the operation without a fee', async () => {
          const erc20Account = createErc20Account({ transactionMaxFee: 1n })
          erc20Account._getExecutionCost = jest.fn().mockResolvedValue({ fee: 0n, token: undefined })

          const result = await erc20Account.propose(TRANSACTION)

          expect(result).toEqual({ proposalId: MOCK_SAFE_OP_HASH, confirmations: 1, threshold: 1, status: 'pending' })
          expect(erc20Account._createSafeOperation).toHaveBeenCalledWith(TRANSACTION, {}, 1n)
          expect(erc20Account._getExecutionCost).toHaveBeenCalledWith({ signature: '0xsignature' }, { ...erc20Account._config })
          expect(coordinator.submitProposal).toHaveBeenCalledTimes(1)
          erc20Account.dispose()
        })

        test('should not apply transactionMaxFee to a sponsored operation', async () => {
          const erc20Account = createErc20Account({ transactionMaxFee: MOCK_FEE - 1n, isSponsored: true })

          const result = await erc20Account.propose(TRANSACTION)

          expect(result.status).toBe('pending')
          expect(erc20Account._createSafeOperation).toHaveBeenCalledWith(TRANSACTION, {}, undefined)
          expect(erc20Account._getExecutionCost).not.toHaveBeenCalled()
          erc20Account.dispose()
        })
      })

      describe('when the call options change the payment mode or token', () => {
        const TRANSACTION = { to: ACCOUNT_2.address, value: 1000n, data: '0x' }
        const OTHER_TOKEN_ADDRESS = '0x9999999999999999999999999999999999999999'

        test('should refuse a switch from native coins to a paymaster token without a transactionMaxFee in the options', async () => {
          const erc20Account = createErc20Account({ useNativeCoins: true, transactionMaxFee: MOCK_FEE })

          const promise = erc20Account.propose(TRANSACTION, { useNativeCoins: false })

          await expect(promise).rejects.toThrow(ValueError)
          await expect(promise).rejects.toThrow("The call options change the payment mode or token, so they must also set 'transactionMaxFee' in the new unit.")

          expect(erc20Account._createSafeOperation).not.toHaveBeenCalled()
          erc20Account.dispose()
        })

        test('should use the transactionMaxFee of the options when they switch from native coins to a paymaster token', async () => {
          const erc20Account = createErc20Account({ useNativeCoins: true, transactionMaxFee: 10n ** 18n })
          const OPTIONS = { useNativeCoins: false, transactionMaxFee: MOCK_FEE }
          erc20Account._getExecutionCost = jest.fn().mockResolvedValue({ fee: MOCK_FEE, token: PAYMASTER_TOKEN_ADDRESS })

          const result = await erc20Account.propose(TRANSACTION, OPTIONS)

          expect(result.status).toBe('pending')
          expect(erc20Account._createSafeOperation).toHaveBeenCalledWith(TRANSACTION, OPTIONS, MOCK_FEE)
          erc20Account.dispose()
        })

        test('should use the transactionMaxFee of the options when they switch from a paymaster token to native coins', async () => {
          const erc20Account = createErc20Account({ transactionMaxFee: MOCK_FEE })
          const OPTIONS = { useNativeCoins: true, transactionMaxFee: 10n ** 18n }
          erc20Account._getExecutionCost = jest.fn().mockResolvedValue({ fee: MOCK_FEE, token: undefined })

          const result = await erc20Account.propose(TRANSACTION, OPTIONS)

          expect(result.status).toBe('pending')
          expect(erc20Account._createSafeOperation).toHaveBeenCalledWith(TRANSACTION, OPTIONS, 10n ** 18n)
          erc20Account.dispose()
        })

        test('should refuse a switch to another paymaster token without a transactionMaxFee in the options', async () => {
          const erc20Account = createErc20Account({ transactionMaxFee: MOCK_FEE })

          const promise = erc20Account.propose(TRANSACTION, { paymasterTokenAddress: OTHER_TOKEN_ADDRESS })

          await expect(promise).rejects.toThrow(ValueError)
          await expect(promise).rejects.toThrow("The call options change the payment mode or token, so they must also set 'transactionMaxFee' in the new unit.")

          expect(erc20Account._createSafeOperation).not.toHaveBeenCalled()
          erc20Account.dispose()
        })

        test('should keep the account transactionMaxFee when the options name the same paymaster token', async () => {
          const erc20Account = createErc20Account({ transactionMaxFee: MOCK_FEE })
          const OPTIONS = { paymasterTokenAddress: '0x1234567890ABCDEF1234567890ABCDEF12345678' }

          await erc20Account.propose(TRANSACTION, OPTIONS)

          expect(erc20Account._createSafeOperation).toHaveBeenCalledWith(TRANSACTION, OPTIONS, MOCK_FEE)
          erc20Account.dispose()
        })

        test('should propose without a max fee when neither the account nor the options set one', async () => {
          const erc20Account = createErc20Account({ useNativeCoins: true })
          const OPTIONS = { useNativeCoins: false }

          await erc20Account.propose(TRANSACTION, OPTIONS)

          expect(erc20Account._createSafeOperation).toHaveBeenCalledWith(TRANSACTION, OPTIONS, undefined)
          expect(erc20Account._getExecutionCost).not.toHaveBeenCalled()
          erc20Account.dispose()
        })

        test('should not require a transactionMaxFee when the options switch to sponsored', async () => {
          const erc20Account = createErc20Account({ transactionMaxFee: MOCK_FEE })
          const OPTIONS = { isSponsored: true }

          await erc20Account.propose(TRANSACTION, OPTIONS)

          expect(erc20Account._createSafeOperation).toHaveBeenCalledWith(TRANSACTION, OPTIONS, undefined)
          erc20Account.dispose()
        })

        test('should refuse a transfer that switches from a paymaster token to native coins without a transferMaxFee in the options', async () => {
          const erc20Account = createErc20Account({ transferMaxFee: MOCK_FEE })

          const promise = erc20Account.proposeTransfer(TRANSFER_OPTIONS, { useNativeCoins: true })

          await expect(promise).rejects.toThrow(ValueError)
          await expect(promise).rejects.toThrow("The call options change the payment mode or token, so they must also set 'transferMaxFee' in the new unit.")

          expect(erc20Account._createSafeOperation).not.toHaveBeenCalled()
          erc20Account.dispose()
        })
      })

      describe('on owner changes and rejections', () => {
        const ADD_OWNER_TRANSACTION = { to: MOCK_SAFE_ADDRESS, value: 0n, data: '0xaddowner' }
        const REMOVE_OWNER_TRANSACTION = { to: MOCK_SAFE_ADDRESS, value: 0n, data: '0xremoveowner' }
        const SWAP_OWNER_TRANSACTION = { to: MOCK_SAFE_ADDRESS, value: 0n, data: '0xswapowner' }
        const CHANGE_THRESHOLD_TRANSACTION = { to: MOCK_SAFE_ADDRESS, value: 0n, data: '0xchangethreshold' }
        const NATIVE_COINS_OPTIONS = { useNativeCoins: true }

        const createOwnerChangeAccount = (config) => {
          const erc20Account = createErc20Account(config)
          erc20Account._getSmartAccount = jest.fn().mockResolvedValue(createMockSmartAccount())
          erc20Account._owners = [ACCOUNT.address]
          return erc20Account
        }

        const OWNER_CHANGES = [
          ['addOwner', (account, options) => account.addOwner(ACCOUNT_2.address, options), ADD_OWNER_TRANSACTION],
          ['removeOwner', (account, options) => account.removeOwner(ACCOUNT_2.address, options), [REMOVE_OWNER_TRANSACTION]],
          ['swapOwner', (account, options) => account.swapOwner(ACCOUNT.address, ACCOUNT_2.address, options), [SWAP_OWNER_TRANSACTION]],
          ['changeThreshold', (account, options) => account.changeThreshold(1, options), CHANGE_THRESHOLD_TRANSACTION],
          ['updateOwners', (account, options) => account.updateOwners([ACCOUNT.address, ACCOUNT_2.address], 1, options), [ADD_OWNER_TRANSACTION]]
        ]

        test.each(OWNER_CHANGES)('%s should throw before signing when the fee of the operation exceeds transactionMaxFee', async (_, proposeOwnerChange, transaction) => {
          const erc20Account = createOwnerChangeAccount({ transactionMaxFee: MOCK_FEE - 1n })

          const promise = proposeOwnerChange(erc20Account, {})

          await expect(promise).rejects.toThrow(ValueError)
          await expect(promise).rejects.toThrow("The estimated fee exceeds the configured 'transactionMaxFee' option.")

          expect(erc20Account._createSafeOperation).toHaveBeenCalledWith(transaction, {}, MOCK_FEE - 1n)
          expect(erc20Account._getExecutionCost).toHaveBeenCalledWith({}, { ...erc20Account._config })
          expect(erc20Account._signTypedData).not.toHaveBeenCalled()
          expect(coordinator.submitProposal).not.toHaveBeenCalled()
          erc20Account.dispose()
        })

        test.each(OWNER_CHANGES)('%s should propose and approve transactionMaxFee to the paymaster when the fee equals it', async (_, proposeOwnerChange, transaction) => {
          const erc20Account = createOwnerChangeAccount({ transactionMaxFee: MOCK_FEE })

          const result = await proposeOwnerChange(erc20Account, {})

          expect(result).toEqual({ proposalId: MOCK_SAFE_OP_HASH, confirmations: 1, threshold: 1, status: 'pending' })
          expect(erc20Account._createSafeOperation).toHaveBeenCalledWith(transaction, {}, MOCK_FEE)
          expect(erc20Account._getExecutionCost).toHaveBeenCalledWith({ signature: '0xsignature' }, { ...erc20Account._config })
          expect(coordinator.submitProposal).toHaveBeenCalledTimes(1)
          erc20Account.dispose()
        })

        test.each(OWNER_CHANGES)('%s should refuse a switch from a paymaster token to native coins without a transactionMaxFee in the options', async (_, proposeOwnerChange) => {
          const erc20Account = createOwnerChangeAccount({ transactionMaxFee: MOCK_FEE })

          const promise = proposeOwnerChange(erc20Account, NATIVE_COINS_OPTIONS)

          await expect(promise).rejects.toThrow(ValueError)
          await expect(promise).rejects.toThrow("The call options change the payment mode or token, so they must also set 'transactionMaxFee' in the new unit.")

          expect(erc20Account._createSafeOperation).not.toHaveBeenCalled()
          erc20Account.dispose()
        })

        test('should refuse a switch that sets transactionMaxFee to undefined in the options', async () => {
          const erc20Account = createOwnerChangeAccount({ transactionMaxFee: MOCK_FEE })

          const promise = erc20Account.addOwner(ACCOUNT_2.address, { ...NATIVE_COINS_OPTIONS, transactionMaxFee: undefined })

          await expect(promise).rejects.toThrow(ValueError)
          await expect(promise).rejects.toThrow("The call options change the payment mode or token, so they must also set 'transactionMaxFee' in the new unit.")

          expect(erc20Account._createSafeOperation).not.toHaveBeenCalled()
          erc20Account.dispose()
        })

        test('should check an owner change against the account transactionMaxFee when no options are given', async () => {
          const erc20Account = createOwnerChangeAccount({ transactionMaxFee: MOCK_FEE - 1n })

          const promise = erc20Account.changeThreshold(1)

          await expect(promise).rejects.toThrow(ValueError)
          await expect(promise).rejects.toThrow("The estimated fee exceeds the configured 'transactionMaxFee' option.")

          expect(erc20Account._createSafeOperation).toHaveBeenCalledWith(CHANGE_THRESHOLD_TRANSACTION, undefined, MOCK_FEE - 1n)
          expect(coordinator.submitProposal).not.toHaveBeenCalled()
          erc20Account.dispose()
        })

        test('should not apply transferMaxFee to an owner change', async () => {
          const erc20Account = createOwnerChangeAccount({ transferMaxFee: MOCK_FEE - 1n })

          const result = await erc20Account.addOwner(ACCOUNT_2.address)

          expect(result.status).toBe('pending')
          expect(erc20Account._createSafeOperation).toHaveBeenCalledWith(ADD_OWNER_TRANSACTION, {}, undefined)
          expect(erc20Account._getExecutionCost).not.toHaveBeenCalled()
          erc20Account.dispose()
        })

        test('should throw before signing when the fee of a rejection exceeds transactionMaxFee', async () => {
          const erc20Account = createOwnerChangeAccount({ transactionMaxFee: MOCK_FEE - 1n })

          const promise = erc20Account.rejectProposal(MOCK_SAFE_OP_HASH)

          await expect(promise).rejects.toThrow(ValueError)
          await expect(promise).rejects.toThrow("The estimated fee exceeds the configured 'transactionMaxFee' option.")

          expect(erc20Account._createSafeOperation).toHaveBeenCalledWith({ to: MOCK_SAFE_ADDRESS, value: '0', data: '0x' }, { customNonce: 0n }, MOCK_FEE - 1n)
          expect(erc20Account._signTypedData).not.toHaveBeenCalled()
          expect(coordinator.submitProposal).not.toHaveBeenCalled()
          erc20Account.dispose()
        })

        test('should propose a rejection and approve transactionMaxFee to the paymaster when the fee equals it', async () => {
          const erc20Account = createOwnerChangeAccount({ transactionMaxFee: MOCK_FEE })

          const result = await erc20Account.rejectProposal(MOCK_SAFE_OP_HASH)

          expect(result).toEqual({ proposalId: MOCK_SAFE_OP_HASH, confirmations: 1, threshold: 1, status: 'pending' })
          expect(erc20Account._createSafeOperation).toHaveBeenCalledWith({ to: MOCK_SAFE_ADDRESS, value: '0', data: '0x' }, { customNonce: 0n }, MOCK_FEE)
          expect(coordinator.submitProposal).toHaveBeenCalledTimes(1)
          erc20Account.dispose()
        })

        test('should not apply transactionMaxFee to a sponsored rejection', async () => {
          const erc20Account = createOwnerChangeAccount({ transactionMaxFee: MOCK_FEE - 1n, isSponsored: true })

          const result = await erc20Account.rejectProposal(MOCK_SAFE_OP_HASH)

          expect(result.status).toBe('pending')
          expect(erc20Account._createSafeOperation).toHaveBeenCalledWith({ to: MOCK_SAFE_ADDRESS, value: '0', data: '0x' }, { customNonce: 0n }, undefined)
          expect(erc20Account._getExecutionCost).not.toHaveBeenCalled()
          erc20Account.dispose()
        })
      })
    })
  })

  describe('Owner Management', () => {
    let mockSmartAccount

    beforeEach(() => {
      mockSmartAccount = createMockSmartAccount()
      account._getSmartAccount = jest.fn().mockResolvedValue(mockSmartAccount)
      account._createSafeOperation = jest.fn().mockResolvedValue({ userOp: {}, smartAccount: mockSmartAccount, chainId: 11155111n })
      account._getProposalId = jest.fn().mockReturnValue(MOCK_SAFE_OP_HASH)
      account._getProposalTypedData = jest.fn().mockReturnValue(MOCK_SAFE_OP_TYPED_DATA)
      account._coordinator = createMockCoordinator()
      account._safeAddress = MOCK_SAFE_ADDRESS
      account._threshold = 1
      account.validateSignerIsOwner = jest.fn().mockResolvedValue(undefined)
    })

    test('addOwner should return propose result', async () => {
      const result = await account.addOwner(ACCOUNT_2.address)

      expect(result.proposalId).toBe(MOCK_SAFE_OP_HASH)
      expect(mockSmartAccount.createStandardAddOwnerWithThresholdMetaTransaction).toHaveBeenCalledWith(ACCOUNT_2.address, 1)
    })

    test('addOwner checksums a lowercased owner address before building the meta-transaction', async () => {
      await account.addOwner(ACCOUNT_2.address.toLowerCase())

      expect(mockSmartAccount.createStandardAddOwnerWithThresholdMetaTransaction).toHaveBeenCalledWith(ACCOUNT_2.address, 1)
    })

    test('removeOwner should return propose result', async () => {
      const result = await account.removeOwner(ACCOUNT_2.address)

      expect(result.proposalId).toBe(MOCK_SAFE_OP_HASH)
      expect(mockSmartAccount.createRemoveOwnerMetaTransaction).toHaveBeenCalled()
    })

    test('swapOwner should return propose result', async () => {
      const result = await account.swapOwner(ACCOUNT.address, ACCOUNT_2.address)

      expect(result.proposalId).toBe(MOCK_SAFE_OP_HASH)
      expect(mockSmartAccount.createSwapOwnerMetaTransactions).toHaveBeenCalled()
    })

    test('changeThreshold should return propose result', async () => {
      const result = await account.changeThreshold(1)

      expect(result.proposalId).toBe(MOCK_SAFE_OP_HASH)
      expect(mockSmartAccount.createChangeThresholdMetaTransaction).toHaveBeenCalledWith(1)
    })

    test('updateOwners removing the head after an add uses the added owner as prevOwner, not the sentinel', async () => {
      const THIRD_OWNER = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8'
      const NEW_OWNER = '0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65'
      account._owners = [ACCOUNT.address, ACCOUNT_2.address, THIRD_OWNER]

      const result = await account.updateOwners([NEW_OWNER, ACCOUNT_2.address, THIRD_OWNER], 1)

      expect(result.proposalId).toBe(MOCK_SAFE_OP_HASH)
      expect(mockSmartAccount.createStandardAddOwnerWithThresholdMetaTransaction).toHaveBeenCalledWith(NEW_OWNER, 1)
      expect(mockSmartAccount.createStandardRemoveOwnerMetaTransaction).toHaveBeenCalledWith(ACCOUNT.address, 1, NEW_OWNER)
    })

    test('updateOwners recomputes prevOwner across sequential removals so the second targets the surviving predecessor', async () => {
      const THIRD_OWNER = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8'
      account._owners = [ACCOUNT.address, ACCOUNT_2.address, THIRD_OWNER]

      await account.updateOwners([ACCOUNT.address], 1)

      expect(mockSmartAccount.createStandardRemoveOwnerMetaTransaction).toHaveBeenNthCalledWith(1, ACCOUNT_2.address, 1, ACCOUNT.address)
      expect(mockSmartAccount.createStandardRemoveOwnerMetaTransaction).toHaveBeenNthCalledWith(2, THIRD_OWNER, 1, ACCOUNT.address)
    })
  })

  describe('custom coordinator injection', () => {
    const createCustomAccount = (coordinator) => {
      const customAccount = new WalletAccountMultisigSafe(SEED_PHRASE, "0'/0/0", {
        ...MOCK_CONFIG,
        coordinator,
        safeOptions: {
          owners: [ACCOUNT.address],
          threshold: 1
        }
      })

      customAccount.quoteSendTransaction = jest.fn().mockResolvedValue({ fee: MOCK_FEE })
      customAccount._createSafeOperation = jest.fn().mockResolvedValue({ userOp: {}, smartAccount: createMockSmartAccount(), chainId: 11155111n })
      customAccount._getProposalId = jest.fn().mockReturnValue(MOCK_SAFE_OP_HASH)
      customAccount._getProposalTypedData = jest.fn().mockReturnValue(MOCK_SAFE_OP_TYPED_DATA)
      customAccount._signTypedData = jest.fn().mockResolvedValue('0xrawsig')
      customAccount._getBundler = jest.fn().mockReturnValue(createMockBundler())
      customAccount._safeAddress = MOCK_SAFE_ADDRESS
      customAccount._threshold = 1
      customAccount.validateSignerIsOwner = jest.fn().mockResolvedValue(undefined)

      return customAccount
    }

    test('propose shares the proposal through the injected coordinator', async () => {
      const customCoordinator = createMockCoordinator()
      const customAccount = createCustomAccount(customCoordinator)

      const result = await customAccount.propose({ to: ACCOUNT_2.address, value: '1000', data: '0x' })

      expect(result.proposalId).toBe(MOCK_SAFE_OP_HASH)
      expect(result.confirmations).toBe(1)
      expect(customCoordinator.submitProposal).toHaveBeenCalledWith(MOCK_SAFE_OP_HASH, expect.anything())

      customAccount.dispose()
    })

    test('approveProposal confirms through the injected coordinator', async () => {
      const customCoordinator = createMockCoordinator({
        getProposal: jest.fn().mockResolvedValue({
          confirmations: [{ owner: ACCOUNT.address }, { owner: ACCOUNT_2.address }],
          userOperation: { nonce: '0' },
          preparedSignature: '0xpreparedsignature'
        })
      })
      const customAccount = createCustomAccount(customCoordinator)

      await customAccount.approveProposal(MOCK_SAFE_OP_HASH)

      expect(customCoordinator.confirmProposal).toHaveBeenCalledWith(MOCK_SAFE_OP_HASH, '0xrawsig')

      customAccount.dispose()
    })
  })
})
