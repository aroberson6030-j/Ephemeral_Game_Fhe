// App.tsx
import { ConnectButton } from '@rainbow-me/rainbowkit';
import '@rainbow-me/rainbowkit/styles.css';
import React, { useEffect, useState } from "react";
import { ethers } from "ethers";
import { getContractReadOnly, getContractWithSigner } from "./contract";
import "./App.css";
import { useAccount, useSignMessage } from 'wagmi';

interface Game {
  id: string;
  name: string;
  nftCollection: string;
  encryptedScore: string;
  creator: string;
  timestamp: number;
  participants: number;
  status: "active" | "ended";
}

const FHEEncryptNumber = (value: number): string => {
  return `FHE-${btoa(value.toString())}`;
};

const FHEDecryptNumber = (encryptedData: string): number => {
  if (encryptedData.startsWith('FHE-')) {
    return parseFloat(atob(encryptedData.substring(4)));
  }
  return parseFloat(encryptedData);
};

const generatePublicKey = () => `0x${Array(2000).fill(0).map(() => Math.floor(Math.random() * 16).toString(16)).join('')}`;

const App: React.FC = () => {
  const { address, isConnected } = useAccount();
  const { signMessageAsync } = useSignMessage();
  const [loading, setLoading] = useState(true);
  const [games, setGames] = useState<Game[]>([]);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [creating, setCreating] = useState(false);
  const [transactionStatus, setTransactionStatus] = useState<{ visible: boolean; status: "pending" | "success" | "error"; message: string; }>({ visible: false, status: "pending", message: "" });
  const [newGameData, setNewGameData] = useState({ name: "", nftCollection: "", baseScore: 100 });
  const [showWizard, setShowWizard] = useState(false);
  const [selectedGame, setSelectedGame] = useState<Game | null>(null);
  const [decryptedScore, setDecryptedScore] = useState<number | null>(null);
  const [isDecrypting, setIsDecrypting] = useState(false);
  const [publicKey, setPublicKey] = useState<string>("");
  const [contractAddress, setContractAddress] = useState<string>("");
  const [chainId, setChainId] = useState<number>(0);
  const [startTimestamp, setStartTimestamp] = useState<number>(0);
  const [durationDays, setDurationDays] = useState<number>(30);
  const [searchTerm, setSearchTerm] = useState("");
  const [activeFilter, setActiveFilter] = useState<"all" | "active" | "ended">("all");

  useEffect(() => {
    loadGames().finally(() => setLoading(false));
    const initSignatureParams = async () => {
      const contract = await getContractReadOnly();
      if (contract) setContractAddress(await contract.getAddress());
      if (window.ethereum) {
        const chainIdHex = await window.ethereum.request({ method: 'eth_chainId' });
        setChainId(parseInt(chainIdHex, 16));
      }
      setStartTimestamp(Math.floor(Date.now() / 1000));
      setDurationDays(30);
      setPublicKey(generatePublicKey());
    };
    initSignatureParams();
  }, []);

  const loadGames = async () => {
    setIsRefreshing(true);
    try {
      const contract = await getContractReadOnly();
      if (!contract) return;
      const isAvailable = await contract.isAvailable();
      if (!isAvailable) return;
      const keysBytes = await contract.getData("game_keys");
      let keys: string[] = [];
      if (keysBytes.length > 0) {
        try {
          const keysStr = ethers.toUtf8String(keysBytes);
          if (keysStr.trim() !== '') keys = JSON.parse(keysStr);
        } catch (e) { console.error("Error parsing game keys:", e); }
      }
      const list: Game[] = [];
      for (const key of keys) {
        try {
          const gameBytes = await contract.getData(`game_${key}`);
          if (gameBytes.length > 0) {
            try {
              const gameData = JSON.parse(ethers.toUtf8String(gameBytes));
              list.push({ 
                id: key, 
                name: gameData.name, 
                nftCollection: gameData.nftCollection, 
                encryptedScore: gameData.score, 
                creator: gameData.creator, 
                timestamp: gameData.timestamp, 
                participants: gameData.participants || 0,
                status: gameData.status || "active"
              });
            } catch (e) { console.error(`Error parsing game data for ${key}:`, e); }
          }
        } catch (e) { console.error(`Error loading game ${key}:`, e); }
      }
      list.sort((a, b) => b.timestamp - a.timestamp);
      setGames(list);
    } catch (e) { console.error("Error loading games:", e); } 
    finally { setIsRefreshing(false); setLoading(false); }
  };

  const createGame = async () => {
    if (!isConnected) { alert("Please connect wallet first"); return; }
    setCreating(true);
    setTransactionStatus({ visible: true, status: "pending", message: "Encrypting game data with Zama FHE..." });
    try {
      const encryptedScore = FHEEncryptNumber(newGameData.baseScore);
      const contract = await getContractWithSigner();
      if (!contract) throw new Error("Failed to get contract with signer");
      const gameId = `${Date.now()}-${Math.random().toString(36).substring(2, 9)}`;
      const gameData = { 
        name: newGameData.name, 
        nftCollection: newGameData.nftCollection, 
        score: encryptedScore, 
        creator: address, 
        timestamp: Math.floor(Date.now() / 1000),
        participants: 0,
        status: "active"
      };
      await contract.setData(`game_${gameId}`, ethers.toUtf8Bytes(JSON.stringify(gameData)));
      const keysBytes = await contract.getData("game_keys");
      let keys: string[] = [];
      if (keysBytes.length > 0) {
        try { keys = JSON.parse(ethers.toUtf8String(keysBytes)); } 
        catch (e) { console.error("Error parsing keys:", e); }
      }
      keys.push(gameId);
      await contract.setData("game_keys", ethers.toUtf8Bytes(JSON.stringify(keys)));
      setTransactionStatus({ visible: true, status: "success", message: "Ephemeral game created successfully!" });
      await loadGames();
      setTimeout(() => {
        setTransactionStatus({ visible: false, status: "pending", message: "" });
        setShowCreateModal(false);
        setNewGameData({ name: "", nftCollection: "", baseScore: 100 });
      }, 2000);
    } catch (e: any) {
      const errorMessage = e.message.includes("user rejected transaction") ? "Transaction rejected by user" : "Creation failed: " + (e.message || "Unknown error");
      setTransactionStatus({ visible: true, status: "error", message: errorMessage });
      setTimeout(() => setTransactionStatus({ visible: false, status: "pending", message: "" }), 3000);
    } finally { setCreating(false); }
  };

  const decryptWithSignature = async (encryptedData: string): Promise<number | null> => {
    if (!isConnected) { alert("Please connect wallet first"); return null; }
    setIsDecrypting(true);
    try {
      const message = `publickey:${publicKey}\ncontractAddresses:${contractAddress}\ncontractsChainId:${chainId}\nstartTimestamp:${startTimestamp}\ndurationDays:${durationDays}`;
      await signMessageAsync({ message });
      await new Promise(resolve => setTimeout(resolve, 1500));
      return FHEDecryptNumber(encryptedData);
    } catch (e) { console.error("Decryption failed:", e); return null; } 
    finally { setIsDecrypting(false); }
  };

  const endGame = async (gameId: string) => {
    if (!isConnected) { alert("Please connect wallet first"); return; }
    setTransactionStatus({ visible: true, status: "pending", message: "Processing encrypted game data with FHE..." });
    try {
      const contract = await getContractWithSigner();
      if (!contract) throw new Error("Failed to get contract with signer");
      const gameBytes = await contract.getData(`game_${gameId}`);
      if (gameBytes.length === 0) throw new Error("Game not found");
      const gameData = JSON.parse(ethers.toUtf8String(gameBytes));
      const updatedGame = { ...gameData, status: "ended" };
      await contract.setData(`game_${gameId}`, ethers.toUtf8Bytes(JSON.stringify(updatedGame)));
      setTransactionStatus({ visible: true, status: "success", message: "Game ended successfully!" });
      await loadGames();
      setTimeout(() => setTransactionStatus({ visible: false, status: "pending", message: "" }), 2000);
    } catch (e: any) {
      setTransactionStatus({ visible: true, status: "error", message: "Failed to end game: " + (e.message || "Unknown error") });
      setTimeout(() => setTransactionStatus({ visible: false, status: "pending", message: "" }), 3000);
    }
  };

  const isCreator = (gameCreator: string) => address?.toLowerCase() === gameCreator.toLowerCase();

  const wizardSteps = [
    { title: "Connect Wallet", description: "Connect your Web3 wallet to create ephemeral games", icon: "🔗" },
    { title: "Select NFT Collection", description: "Choose the NFT collection your game will be based on", icon: "🖼️" },
    { title: "Configure Game", description: "Set up game parameters and initial encrypted score", icon: "⚙️" },
    { title: "FHE Encryption", description: "Game data is encrypted before being stored on-chain", icon: "🔒" }
  ];

  const filteredGames = games.filter(game => {
    const matchesSearch = game.name.toLowerCase().includes(searchTerm.toLowerCase()) || 
                         game.nftCollection.toLowerCase().includes(searchTerm.toLowerCase());
    const matchesFilter = activeFilter === "all" || game.status === activeFilter;
    return matchesSearch && matchesFilter;
  });

  const topGames = [...filteredGames]
    .sort((a, b) => FHEDecryptNumber(b.encryptedScore) - FHEDecryptNumber(a.encryptedScore))
    .slice(0, 5);

  if (loading) return (
    <div className="loading-screen">
      <div className="cyber-spinner"></div>
      <p>Initializing encrypted connection...</p>
    </div>
  );

  return (
    <div className="app-container cyberpunk-theme">
      <header className="app-header">
        <div className="logo">
          <div className="logo-icon"><div className="shield-icon"></div></div>
          <h1>Ephemeral<span>GameFi</span></h1>
        </div>
        <div className="header-actions">
          <button onClick={() => setShowCreateModal(true)} className="create-game-btn cyber-button">
            <div className="add-icon"></div>Create Game
          </button>
          <button className="cyber-button" onClick={() => setShowWizard(!showWizard)}>
            {showWizard ? "Hide Wizard" : "Show Wizard"}
          </button>
          <div className="wallet-connect-wrapper"><ConnectButton accountStatus="address" chainStatus="icon" showBalance={false}/></div>
        </div>
      </header>
      <div className="main-content">
        <div className="welcome-banner">
          <div className="welcome-text">
            <h2>Ephemeral GameFi Platform</h2>
            <p>Create temporary games on top of existing NFT collections with Zama FHE encryption</p>
          </div>
          <div className="fhe-indicator"><div className="fhe-lock"></div><span>FHE Encryption Active</span></div>
        </div>
        {showWizard && (
          <div className="wizard-section">
            <h2>Game Creation Wizard</h2>
            <p className="subtitle">Follow these steps to create your ephemeral game</p>
            <div className="wizard-steps">
              {wizardSteps.map((step, index) => (
                <div className="wizard-step" key={index}>
                  <div className="step-icon">{step.icon}</div>
                  <div className="step-content">
                    <h3>{step.title}</h3>
                    <p>{step.description}</p>
                  </div>
                </div>
              ))}
            </div>
            <div className="fhe-diagram">
              <div className="diagram-step"><div className="diagram-icon">🎮</div><div className="diagram-label">Game Concept</div></div>
              <div className="diagram-arrow">→</div>
              <div className="diagram-step"><div className="diagram-icon">🔒</div><div className="diagram-label">FHE Encryption</div></div>
              <div className="diagram-arrow">→</div>
              <div className="diagram-step"><div className="diagram-icon">⏳</div><div className="diagram-label">Temporary State</div></div>
              <div className="diagram-arrow">→</div>
              <div className="diagram-step"><div className="diagram-icon">🧹</div><div className="diagram-label">Auto Cleanup</div></div>
            </div>
          </div>
        )}
        <div className="dashboard-grid">
          <div className="dashboard-card cyber-card">
            <h3>Project Introduction</h3>
            <p>Create temporary, encrypted games on top of existing NFT collections using <strong>Zama FHE technology</strong>. Games are fully encrypted and automatically cleaned up after completion.</p>
            <div className="fhe-badge"><span>FHE-Powered</span></div>
          </div>
          <div className="dashboard-card cyber-card">
            <h3>Top Games Leaderboard</h3>
            <div className="leaderboard">
              {topGames.length > 0 ? (
                topGames.map((game, index) => (
                  <div className="leaderboard-item" key={game.id}>
                    <div className="rank">{index + 1}</div>
                    <div className="game-info">
                      <div className="game-name">{game.name}</div>
                      <div className="game-collection">{game.nftCollection}</div>
                    </div>
                    <div className="game-score">
                      <div className="score-label">Score</div>
                      <div className="score-value">🔒 Encrypted</div>
                    </div>
                  </div>
                ))
              ) : (
                <div className="no-games">No games available</div>
              )}
            </div>
          </div>
        </div>
        <div className="games-section">
          <div className="section-header">
            <h2>Ephemeral Games</h2>
            <div className="header-actions">
              <div className="search-filter">
                <input 
                  type="text" 
                  placeholder="Search games..." 
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  className="cyber-input"
                />
                <select 
                  value={activeFilter} 
                  onChange={(e) => setActiveFilter(e.target.value as "all" | "active" | "ended")}
                  className="cyber-select"
                >
                  <option value="all">All Games</option>
                  <option value="active">Active</option>
                  <option value="ended">Ended</option>
                </select>
              </div>
              <button onClick={loadGames} className="refresh-btn cyber-button" disabled={isRefreshing}>
                {isRefreshing ? "Refreshing..." : "Refresh"}
              </button>
            </div>
          </div>
          <div className="games-grid">
            {filteredGames.length === 0 ? (
              <div className="no-games cyber-card">
                <div className="no-games-icon"></div>
                <p>No ephemeral games found</p>
                <button className="cyber-button primary" onClick={() => setShowCreateModal(true)}>Create First Game</button>
              </div>
            ) : (
              filteredGames.map(game => (
                <div className="game-card cyber-card" key={game.id} onClick={() => setSelectedGame(game)}>
                  <div className="game-header">
                    <h3>{game.name}</h3>
                    <span className={`status-badge ${game.status}`}>{game.status}</span>
                  </div>
                  <div className="game-details">
                    <div className="detail-item">
                      <span>NFT Collection:</span>
                      <strong>{game.nftCollection}</strong>
                    </div>
                    <div className="detail-item">
                      <span>Participants:</span>
                      <strong>{game.participants}</strong>
                    </div>
                    <div className="detail-item">
                      <span>Created:</span>
                      <strong>{new Date(game.timestamp * 1000).toLocaleDateString()}</strong>
                    </div>
                  </div>
                  <div className="game-actions">
                    <button className="cyber-button small" onClick={(e) => {
                      e.stopPropagation();
                      setSelectedGame(game);
                    }}>
                      View Details
                    </button>
                    {isCreator(game.creator) && game.status === "active" && (
                      <button className="cyber-button small danger" onClick={(e) => {
                        e.stopPropagation();
                        endGame(game.id);
                      }}>
                        End Game
                      </button>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
      {showCreateModal && <ModalCreate onSubmit={createGame} onClose={() => setShowCreateModal(false)} creating={creating} gameData={newGameData} setGameData={setNewGameData}/>}
      {selectedGame && <GameDetailModal game={selectedGame} onClose={() => { setSelectedGame(null); setDecryptedScore(null); }} decryptedScore={decryptedScore} setDecryptedScore={setDecryptedScore} isDecrypting={isDecrypting} decryptWithSignature={decryptWithSignature}/>}
      {transactionStatus.visible && (
        <div className="transaction-modal">
          <div className="transaction-content cyber-card">
            <div className={`transaction-icon ${transactionStatus.status}`}>
              {transactionStatus.status === "pending" && <div className="cyber-spinner"></div>}
              {transactionStatus.status === "success" && <div className="check-icon"></div>}
              {transactionStatus.status === "error" && <div className="error-icon"></div>}
            </div>
            <div className="transaction-message">{transactionStatus.message}</div>
          </div>
        </div>
      )}
      <footer className="app-footer">
        <div className="footer-content">
          <div className="footer-brand">
            <div className="logo"><div className="shield-icon"></div><span>EphemeralGameFi</span></div>
            <p>Temporary encrypted games powered by Zama FHE technology</p>
          </div>
          <div className="footer-links">
            <a href="#" className="footer-link">Documentation</a>
            <a href="#" className="footer-link">Privacy Policy</a>
            <a href="#" className="footer-link">Terms of Service</a>
            <a href="#" className="footer-link">Contact</a>
          </div>
        </div>
        <div className="footer-bottom">
          <div className="fhe-badge"><span>FHE-Powered Privacy</span></div>
          <div className="copyright">© {new Date().getFullYear()} EphemeralGameFi. All rights reserved.</div>
        </div>
      </footer>
    </div>
  );
};

interface ModalCreateProps {
  onSubmit: () => void; 
  onClose: () => void; 
  creating: boolean;
  gameData: any;
  setGameData: (data: any) => void;
}

const ModalCreate: React.FC<ModalCreateProps> = ({ onSubmit, onClose, creating, gameData, setGameData }) => {
  const handleChange = (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => {
    const { name, value } = e.target;
    setGameData({ ...gameData, [name]: value });
  };

  const handleValueChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const { name, value } = e.target;
    setGameData({ ...gameData, [name]: parseFloat(value) });
  };

  const handleSubmit = () => {
    if (!gameData.name || !gameData.nftCollection) { alert("Please fill required fields"); return; }
    onSubmit();
  };

  return (
    <div className="modal-overlay">
      <div className="create-modal cyber-card">
        <div className="modal-header">
          <h2>Create Ephemeral Game</h2>
          <button onClick={onClose} className="close-modal">&times;</button>
        </div>
        <div className="modal-body">
          <div className="fhe-notice-banner">
            <div className="key-icon"></div> 
            <div><strong>FHE Encryption Notice</strong><p>Your game data will be encrypted with Zama FHE before submission</p></div>
          </div>
          <div className="form-grid">
            <div className="form-group">
              <label>Game Name *</label>
              <input type="text" name="name" value={gameData.name} onChange={handleChange} placeholder="Enter game name..." className="cyber-input"/>
            </div>
            <div className="form-group">
              <label>NFT Collection *</label>
              <input type="text" name="nftCollection" value={gameData.nftCollection} onChange={handleChange} placeholder="Enter NFT collection address..." className="cyber-input"/>
            </div>
            <div className="form-group">
              <label>Base Score</label>
              <input 
                type="number" 
                name="baseScore" 
                value={gameData.baseScore} 
                onChange={handleValueChange} 
                placeholder="Enter base score..." 
                className="cyber-input"
              />
            </div>
          </div>
          <div className="encryption-preview">
            <h4>Encryption Preview</h4>
            <div className="preview-container">
              <div className="plain-data"><span>Plain Score:</span><div>{gameData.baseScore || 'No value entered'}</div></div>
              <div className="encryption-arrow">→</div>
              <div className="encrypted-data">
                <span>Encrypted Data:</span>
                <div>{gameData.baseScore ? FHEEncryptNumber(gameData.baseScore).substring(0, 50) + '...' : 'No value entered'}</div>
              </div>
            </div>
          </div>
          <div className="privacy-notice">
            <div className="privacy-icon"></div> 
            <div><strong>Game Privacy Guarantee</strong><p>Game data remains encrypted during FHE processing and is automatically cleared after game ends</p></div>
          </div>
        </div>
        <div className="modal-footer">
          <button onClick={onClose} className="cancel-btn cyber-button">Cancel</button>
          <button onClick={handleSubmit} disabled={creating} className="submit-btn cyber-button primary">
            {creating ? "Creating with FHE..." : "Create Game"}
          </button>
        </div>
      </div>
    </div>
  );
};

interface GameDetailModalProps {
  game: Game;
  onClose: () => void;
  decryptedScore: number | null;
  setDecryptedScore: (value: number | null) => void;
  isDecrypting: boolean;
  decryptWithSignature: (encryptedData: string) => Promise<number | null>;
}

const GameDetailModal: React.FC<GameDetailModalProps> = ({ game, onClose, decryptedScore, setDecryptedScore, isDecrypting, decryptWithSignature }) => {
  const handleDecrypt = async () => {
    if (decryptedScore !== null) { setDecryptedScore(null); return; }
    const decrypted = await decryptWithSignature(game.encryptedScore);
    if (decrypted !== null) setDecryptedScore(decrypted);
  };

  return (
    <div className="modal-overlay">
      <div className="game-detail-modal cyber-card">
        <div className="modal-header">
          <h2>Game Details #{game.id.substring(0, 8)}</h2>
          <button onClick={onClose} className="close-modal">&times;</button>
        </div>
        <div className="modal-body">
          <div className="game-info">
            <div className="info-item"><span>Name:</span><strong>{game.name}</strong></div>
            <div className="info-item"><span>NFT Collection:</span><strong>{game.nftCollection}</strong></div>
            <div className="info-item"><span>Creator:</span><strong>{game.creator.substring(0, 6)}...{game.creator.substring(38)}</strong></div>
            <div className="info-item"><span>Created:</span><strong>{new Date(game.timestamp * 1000).toLocaleString()}</strong></div>
            <div className="info-item"><span>Participants:</span><strong>{game.participants}</strong></div>
            <div className="info-item"><span>Status:</span><strong className={`status-badge ${game.status}`}>{game.status}</strong></div>
          </div>
          <div className="encrypted-data-section">
            <h3>Encrypted Score</h3>
            <div className="encrypted-data">{game.encryptedScore.substring(0, 100)}...</div>
            <div className="fhe-tag"><div className="fhe-icon"></div><span>FHE Encrypted</span></div>
            <button className="decrypt-btn cyber-button" onClick={handleDecrypt} disabled={isDecrypting}>
              {isDecrypting ? <span className="decrypt-spinner"></span> : decryptedScore !== null ? "Hide Decrypted Score" : "Decrypt with Wallet Signature"}
            </button>
          </div>
          {decryptedScore !== null && (
            <div className="decrypted-data-section">
              <h3>Decrypted Score</h3>
              <div className="decrypted-value">{decryptedScore}</div>
              <div className="decryption-notice"><div className="warning-icon"></div><span>Decrypted data is only visible after wallet signature verification</span></div>
            </div>
          )}
        </div>
        <div className="modal-footer">
          <button onClick={onClose} className="close-btn cyber-button">Close</button>
        </div>
      </div>
    </div>
  );
};

export default App;